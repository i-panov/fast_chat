package transport

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"

	"fast_chat/config"
	"fast_chat/model"
	"fast_chat/ratelimit"
	"fast_chat/service"
	"fast_chat/sse"
	"fast_chat/store"
)

func newTransportTestServer(t *testing.T) *Transport {
	t.Helper()

	transport, _ := newTransportTestServerWithHub(t, nil)

	return transport
}

// newTransportTestServerWithHub builds the transport and also returns its SSE
// hub, which a test needs when it wants to close it and watch an open stream
// react. Every other test helper delegates here.
func newTransportTestServerWithHub(t *testing.T, rl *RateLimiters) (*Transport, *sse.Hub) {
	t.Helper()

	transport, hub, _ := newTransportFixture(t, rl)

	return transport, hub
}

// newTransportFixture builds the transport with its hub and store. Tests that
// seed rows directly (users, rate-limit buckets) need the store too.
func newTransportFixture(t *testing.T, rl *RateLimiters) (*Transport, *sse.Hub, *store.Store) {
	t.Helper()

	hub := sse.NewHub(service.TypingThrottleInterval * 5)
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}

	if err := db.AutoMigrate(
		&model.User{}, &model.Session{}, &model.Chat{}, &store.ChatMember{},
		&model.Message{}, &model.MessageReaction{}, &model.ReactionDeletion{}, &model.ChatPin{}, &model.UserBlock{}, &model.UserDevice{}, &model.Thread{}, &model.File{},
		&model.MessageFile{}, &model.DeletedMessage{},
		&model.DeletedChat{}, &model.PushSubscription{}, &model.FederationOp{}, &model.FederationCursor{},
		&model.MessageReadStatus{}, &model.FederationOp{}, &model.FederationCursor{},
		&model.AdminAuditLog{},
	); err != nil {
		t.Fatal(err)
	}

	cfg := &config.Config{
		Server: config.ServerConfig{Domain: "localhost:8080", Port: 8080},
		CORS:   config.CORSConfig{Origin: "*"},
		Auth:   config.AuthConfig{TokenExpiry: 24 * time.Hour, TokenExpiryWarning: 5 * time.Minute},
	}

	st := store.New(db)
	svc := service.New(st, cfg, hub, nil)

	return New(&Deps{Hub: hub, Store: st, Svc: svc, Cfg: cfg, RateLimiters: rl}), hub, st
}

// newTransportTestServerWithRL builds a transport wired with the given rate
// limiters (nil disables the per-route middleware).
func newTransportTestServerWithRL(t *testing.T, rl *RateLimiters) *Transport {
	t.Helper()

	transport, _ := newTransportTestServerWithHub(t, rl)

	return transport
}

func TestTransportSSEConnected(t *testing.T) {
	transport := newTransportTestServer(t)

	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/events?connectionId=test-conn-1", http.NoBody)
	rec := httptest.NewRecorder()

	// Use a context with timeout so the test doesn't hang on the endless loop.
	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	req = req.WithContext(ctx)

	transport.Handler().ServeHTTP(rec, req)

	body := rec.Body.String()
	if !strings.Contains(body, "event: connected") {
		t.Fatalf("expected connected event, got: %q", body)
	}

	if !strings.Contains(body, `"status":"ok"`) {
		t.Fatalf("expected status ok, got: %q", body)
	}

	ct := rec.Header().Get("Content-Type")
	if ct != "text/event-stream" {
		t.Errorf("Content-Type = %q, want text/event-stream", ct)
	}
}

func TestTransportSSEMissingConnectionID(t *testing.T) {
	transport := newTransportTestServer(t)

	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/events", http.NoBody)
	rec := httptest.NewRecorder()

	transport.Handler().ServeHTTP(rec, req)

	// Missing connectionId returns 400 to match pre-migration behavior.
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", rec.Code)
	}
}

func TestTransportSSEStreamStaysOpen(t *testing.T) {
	transport := newTransportTestServer(t)

	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()

	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/events?connectionId=open-test", http.NoBody).WithContext(ctx)
	rec := httptest.NewRecorder()

	transport.Handler().ServeHTTP(rec, req)

	// The stream should stay open for the duration of the context and emit
	// the connected event. If it closed early, we'd see no output.
	body := rec.Body.String()
	if !strings.Contains(body, "event: connected") {
		t.Fatalf("expected connected event before stream close, got: %q", body)
	}
}

// Only the owner-facing bot writes are throttled: the collection and its
// children, not lookalike prefixes and not the Bot API.
func TestIsBotManagementMutation(t *testing.T) {
	cases := []struct {
		method, path string
		want         bool
	}{
		{http.MethodPost, "/api/bots", true},
		{http.MethodDelete, "/api/bots", true},
		{http.MethodPost, "/api/bots/x_bot/token", true},
		{http.MethodDelete, "/api/bots/x_bot", true},
		{http.MethodGet, "/api/bots", false},
		{http.MethodGet, "/api/bots/x_bot/token", false},
		{http.MethodPost, "/api/bot-api/sendMessage", false},
		{http.MethodPost, "/api/botsettings", false},
		{http.MethodPatch, "/api/bots/x_bot", false},
	}

	for _, tc := range cases {
		req := httptest.NewRequestWithContext(context.Background(), tc.method, tc.path, http.NoBody)
		if got := isBotManagementMutation(req); got != tc.want {
			t.Errorf("isBotManagementMutation(%s %s) = %v, want %v", tc.method, tc.path, got, tc.want)
		}
	}
}

func TestTransportRateLimit(t *testing.T) {
	rl := &RateLimiters{
		Extractor: ratelimit.NewClientIPExtractor(nil),
		SendCode:  ratelimit.New(1, time.Minute, 10000),
	}
	transport := newTransportTestServerWithRL(t, rl)
	t.Cleanup(func() { rl.SendCode.Close() })

	body := `{"email":"test@example.com"}`

	for i := range 2 {
		req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/auth/send-code", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()

		transport.Handler().ServeHTTP(rec, req)

		if i == 0 {
			if rec.Code != http.StatusOK {
				t.Fatalf("first request: expected 200, got %d: %s", rec.Code, rec.Body.String())
			}

			continue
		}

		if rec.Code != http.StatusTooManyRequests {
			t.Fatalf("second request: expected 429, got %d: %s", rec.Code, rec.Body.String())
		}

		if got := rec.Body.String(); got != "{\"error\":\"too many requests\"}\n" {
			t.Errorf("429 body = %q, want JSON error", got)
		}
		if rec.Header().Get("Retry-After") == "" {
			t.Error("429 response must carry Retry-After")
		}
	}
}

func TestTransportMaxBody(t *testing.T) {
	transport := newTransportTestServer(t)

	// Oversized body (> Huma's built-in 1MB MaxBodyBytes) is rejected before
	// it can reach the service. Huma answers 413 (pre-migration: 400).
	big := strings.Repeat("a", 2<<20)
	req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/auth/send-code", strings.NewReader(`{"email":"`+big+`"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()

	transport.Handler().ServeHTTP(rec, req)

	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for oversized body, got %d", rec.Code)
	}
}

// newFallbackTestServer wires the transport behind FallbackHandler over a
// infra mux that fails the test if a migrated route ever reaches it.
func newFallbackTestServer(t *testing.T) (http.Handler, *store.Store, *sse.Hub) {
	t.Helper()

	st := newTestStore(t)
	hub := newTestHub()
	cfg := testAPIConfig()
	cfg.Uploads = config.UploadsConfig{Dir: t.TempDir()}
	svc := newTestService(st, hub)
	transport := New(&Deps{Hub: hub, Store: st, Svc: svc, Cfg: cfg})

	infraMux := http.NewServeMux()
	infraMux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		t.Error("request fell through to the infra transport")
		w.WriteHeader(http.StatusTeapot)
	})

	return transport.FallbackHandler(infraMux), st, hub
}

// TestFallbackSSEAuthUnknownConnection covers a migrated operation answering a
// legitimate 404: FallbackHandler must replay the Huma response, not treat it
// as a route miss and fall through to the infra mux.
func TestFallbackSSEAuthUnknownConnection(t *testing.T) {
	h, st, _ := newFallbackTestServer(t)
	user := createTestUser(t, st)

	body := fmt.Sprintf(`{"connectionId":"missing-conn","token":%q}`, user.Token)
	req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/auth/sse-auth", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d: %s", rec.Code, rec.Body.String())
	}

	var resp map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("error body not JSON: %v (body=%q)", err, rec.Body.String())
	}

	if resp["error"] != "connection not found" {
		t.Errorf("error = %v, want %q (body=%q)", resp["error"], "connection not found", rec.Body.String())
	}
}

// readSSEEvent reads one SSE frame ("event: X\ndata: Y") from the stream.
func readSSEEvent(t *testing.T, r *bufio.Reader) (string, string) {
	t.Helper()

	event := ""
	data := ""

	for {
		line, err := r.ReadString('\n')
		if err != nil {
			t.Fatalf("reading SSE stream: %v", err)
		}

		line = strings.TrimRight(line, "\n")

		switch {
		case strings.HasPrefix(line, "event: "):
			event = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "data: "):
			data = strings.TrimPrefix(line, "data: ")
		case line == "":
			if event != "" || data != "" {
				return event, data
			}
		}
	}
}

// TestFallbackSSEConnectAndAuth runs the real wire sequence: open the SSE
// stream, wait for connected, then authenticate the connection. Catches the
// register-after-connected race where sse-auth could 404 right after
// connected.
func TestFallbackSSEConnectAndAuth(t *testing.T) {
	h, st, _ := newFallbackTestServer(t)
	user := createTestUser(t, st)

	ts := httptest.NewServer(h)
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/events?connectionId=full-scenario", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if ct := resp.Header.Get("Content-Type"); ct != "text/event-stream" {
		t.Errorf("Content-Type = %q, want text/event-stream", ct)
	}

	event, data := readSSEEvent(t, bufio.NewReader(resp.Body))
	if event != "connected" {
		t.Fatalf("first SSE event = %q, want connected", event)
	}

	if data != `{"status":"ok"}` {
		t.Errorf("connected data = %q", data)
	}

	authBody := fmt.Sprintf(`{"connectionId":"full-scenario","token":%q}`, user.Token)
	authReq, err := http.NewRequestWithContext(context.Background(), http.MethodPost, ts.URL+"/api/auth/sse-auth", strings.NewReader(authBody))
	if err != nil {
		t.Fatal(err)
	}

	authReq.Header.Set("Content-Type", "application/json")
	authResp, err := http.DefaultClient.Do(authReq)
	if err != nil {
		t.Fatal(err)
	}
	defer authResp.Body.Close()

	if authResp.StatusCode != http.StatusOK {
		t.Fatalf("sse-auth: expected 200, got %d", authResp.StatusCode)
	}
}

// TestFallbackSSEPresenceCleanup verifies the deferred cleanup: after the SSE
// connection closes, the user's presence is removed from the store.
func TestFallbackSSEPresenceCleanup(t *testing.T) {
	h, st, _ := newFallbackTestServer(t)
	user := createTestUser(t, st)

	session, _, ok := st.GetSessionByToken(context.Background(), user.Token)
	if !ok {
		t.Fatal("test user has no session")
	}

	ts := httptest.NewServer(h)
	defer ts.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/events?connectionId=cleanup-test", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}

	event, _ := readSSEEvent(t, bufio.NewReader(resp.Body))
	if event != "connected" {
		t.Fatalf("first SSE event = %q, want connected", event)
	}

	authBody := fmt.Sprintf(`{"connectionId":"cleanup-test","token":%q}`, user.Token)
	authReq, err := http.NewRequestWithContext(context.Background(), http.MethodPost, ts.URL+"/api/auth/sse-auth", strings.NewReader(authBody))
	if err != nil {
		t.Fatal(err)
	}

	authReq.Header.Set("Content-Type", "application/json")
	authResp, err := http.DefaultClient.Do(authReq)
	if err != nil {
		t.Fatal(err)
	}

	authResp.Body.Close()

	if authResp.StatusCode != http.StatusOK {
		t.Fatalf("sse-auth: expected 200, got %d", authResp.StatusCode)
	}

	if !st.IsOnline(user.ID) {
		t.Fatal("expected user to be online after sse-auth")
	}
	if !st.IsSessionOnline(session.ID) {
		t.Fatal("expected session to be online after sse-auth")
	}

	// Close the stream; the deferred cleanup must remove presence.
	cancel()
	resp.Body.Close()

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if !st.IsOnline(user.ID) && !st.IsSessionOnline(session.ID) {
			return
		}

		time.Sleep(10 * time.Millisecond)
	}

	t.Fatal("presence was not cleaned up after SSE connection closed")
}

// TestFallbackSSEAuthInvalidToken mirrors the pre-migration "invalid token is
// unauthorized" case for the migrated sse-auth operation.
func TestFallbackSSEAuthInvalidToken(t *testing.T) {
	h, _, _ := newFallbackTestServer(t)

	req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/auth/sse-auth", strings.NewReader(`{"connectionId":"c1","token":"bogus"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d: %s", rec.Code, rec.Body.String())
	}
}

// TestFallbackSSEEventFlow verifies the full event pipeline on the wire:
// connected → sse-auth → hub event delivered to the authenticated stream.
func TestFallbackSSEEventFlow(t *testing.T) {
	h, st, hub := newFallbackTestServer(t)
	user := createTestUser(t, st)

	ts := httptest.NewServer(h)
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/events?connectionId=flow-conn", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	reader := bufio.NewReader(resp.Body)

	event, _ := readSSEEvent(t, reader)
	if event != "connected" {
		t.Fatalf("first SSE event = %q, want connected", event)
	}

	authBody := fmt.Sprintf(`{"connectionId":"flow-conn","token":%q}`, user.Token)
	authReq, err := http.NewRequestWithContext(context.Background(), http.MethodPost, ts.URL+"/api/auth/sse-auth", strings.NewReader(authBody))
	if err != nil {
		t.Fatal(err)
	}

	authReq.Header.Set("Content-Type", "application/json")
	authResp, err := http.DefaultClient.Do(authReq)
	if err != nil {
		t.Fatal(err)
	}

	authResp.Body.Close()

	if authResp.StatusCode != http.StatusOK {
		t.Fatalf("sse-auth: expected 200, got %d", authResp.StatusCode)
	}

	hub.Send(user.ID, sse.Event{Event: "message", Data: map[string]string{"m": "x"}})

	deadline := time.Now().Add(2 * time.Second)
	for {
		if time.Now().After(deadline) {
			t.Fatalf("expected message event on stream, got nothing; connected block seen so far")
		}

		var data string

		event, data = readSSEEvent(t, reader)
		if event == "message" {
			if data != `{"m":"x"}` {
				t.Errorf("message data = %q", data)
			}

			return
		}
	}
}

type recordingWriter struct {
	header   http.Header
	body     bytes.Buffer
	status   int
	flushed  bool
	wroteHdr bool
}

func newRecordingWriter() *recordingWriter {
	return &recordingWriter{header: make(http.Header)}
}

func (r *recordingWriter) Header() http.Header { return r.header }

func (r *recordingWriter) Write(p []byte) (int, error) {
	if !r.wroteHdr {
		r.wroteHdr = true
		if r.status == 0 {
			r.status = http.StatusOK
		}
	}

	return r.body.Write(p)
}

func (r *recordingWriter) WriteHeader(code int) {
	if r.wroteHdr {
		return
	}

	r.wroteHdr = true
	r.status = code
}

func (r *recordingWriter) Flush() { r.flushed = true }

type signallingRecorder struct {
	*httptest.ResponseRecorder
	wrote chan struct{}
	once  sync.Once
}

func (r *signallingRecorder) Write(p []byte) (int, error) {
	r.once.Do(func() { close(r.wrote) })

	return r.ResponseRecorder.Write(p)
}

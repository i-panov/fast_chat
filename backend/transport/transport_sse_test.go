package transport

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"fast_chat/ratelimit"
	"fast_chat/sse"
)

// TestFallbackSSEUnauthorizedNoEvents mirrors the pre-migration guarantee: a
// connection that never called sse-auth must not receive hub events.
func TestFallbackSSEUnauthorizedNoEvents(t *testing.T) {
	h, st, hub := newFallbackTestServer(t)
	user := createTestUser(t, st)

	ts := httptest.NewServer(h)
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/events?connectionId=noauth-conn", http.NoBody)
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

	hub.Send(user.ID, sse.Event{Event: "message", Data: map[string]string{"m": "x"}})

	// The stream must stay silent: heartbeats only start after 30s and the
	// connection is unauthorized, so the next read blocks unless a hub event
	// arrives.
	done := make(chan struct{})
	go func() {
		defer close(done)

		_, _ = reader.ReadString('\n') // blocks unless an event arrives
	}()

	select {
	case <-done:
		t.Fatal("unauthorized connection received an event")
	case <-time.After(400 * time.Millisecond):
	}
}

// The heartbeat validates the session by ID, so a revoked session expires its
// stream even when the connection's recorded expiry is still in the future.

// The heartbeat validates the session by ID, so a revoked session expires its
// stream even when the connection's recorded expiry is still in the future.
func TestSSEHeartbeatRevalidatesSession(t *testing.T) {
	st := newTestStore(t)
	hub := newTestHub()
	t.Cleanup(hub.Close)
	cfg := testAPIConfig()
	user := createTestUser(t, st)

	session, _, ok := st.GetSessionByToken(context.Background(), user.Token)
	if !ok {
		t.Fatal("test user has no session")
	}

	conn := hub.Register("c1")
	if err := hub.AuthenticateSession("c1", user.ID, session.ID, session.ExpiresAt); err != nil {
		t.Fatal(err)
	}

	if expired, warn, _ := checkSSEHeartbeat(context.Background(), conn, st, cfg); expired || warn {
		t.Fatalf("live session: expired=%v warn=%v", expired, warn)
	}

	if err := st.RevokeSession(context.Background(), user.ID, session.ID); err != nil {
		t.Fatalf("RevokeSession: %v", err)
	}

	if expired, _, _ := checkSSEHeartbeat(context.Background(), conn, st, cfg); !expired {
		t.Fatal("revoked session must expire the stream")
	}
}

// Closing the session ends its live stream and removes its presence.

// Closing the session ends its live stream and removes its presence.
func TestSSECloseSessionEndsStream(t *testing.T) {
	h, st, hub := newFallbackTestServer(t)
	user := createTestUser(t, st)

	session, _, ok := st.GetSessionByToken(context.Background(), user.Token)
	if !ok {
		t.Fatal("test user has no session")
	}

	ts := httptest.NewServer(h)
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/events?connectionId=session-close", http.NoBody)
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

	authBody := fmt.Sprintf(`{"connectionId":"session-close","token":%q}`, user.Token)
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

	hub.CloseSession(session.ID)

	done := make(chan error, 1)

	go func() {
		_, err := reader.ReadString('\n')
		done <- err
	}()

	select {
	case err := <-done:
		if err == nil {
			t.Fatal("expected the stream to end after its session was closed")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the stream did not end after its session was closed")
	}

	if st.IsSessionOnline(session.ID) {
		t.Error("session presence must be removed when its stream ends")
	}
	if st.IsOnline(user.ID) {
		t.Error("user presence must be removed with the last stream")
	}
}

// recordingWriter is a minimal http.ResponseWriter/Flusher that records what
// reaches the real transport.

func TestFallbackBufferStreamsThrough(t *testing.T) {
	// A matched streaming response must reach the underlying writer as soon as
	// it begins; the buffer must not accumulate the body.
	underlying := newRecordingWriter()
	buf := newFallbackBuffer(underlying)

	buf.Header().Set("Content-Type", "text/event-stream")
	buf.WriteHeader(http.StatusOK)

	if !buf.passthrough {
		t.Fatal("expected pass-through mode after WriteHeader on a matched response")
	}

	if _, err := buf.Write([]byte("event: connected\n\n")); err != nil {
		t.Fatal(err)
	}

	buf.Flush()

	if !underlying.flushed {
		t.Fatal("expected Flush to be forwarded to the underlying writer")
	}

	if got := underlying.body.String(); got != "event: connected\n\n" {
		t.Fatalf("underlying body = %q, want the streamed chunk", got)
	}

	if underlying.status != http.StatusOK {
		t.Fatalf("underlying status = %d, want 200", underlying.status)
	}

	// Subsequent writes keep flowing straight through.
	if _, err := buf.Write([]byte("event: ping\ndata: {}\n\n")); err != nil {
		t.Fatal(err)
	}

	if got := underlying.body.String(); got != "event: connected\n\nevent: ping\ndata: {}\n\n" {
		t.Fatalf("underlying body = %q", got)
	}
}

func TestFallbackBufferKeepsMissBuffered(t *testing.T) {
	// A route-miss response (marker header) stays buffered so nothing reaches
	// the underlying writer before the infra transport takes over.
	underlying := newRecordingWriter()
	buf := newFallbackBuffer(underlying)

	buf.Header().Set(routeMissHeader, "1")
	buf.WriteHeader(http.StatusNotFound)
	_, _ = buf.Write([]byte("404 page not found"))

	if !buf.miss {
		t.Fatal("expected miss detection via marker header")
	}

	if underlying.body.Len() != 0 || underlying.status != 0 {
		t.Fatalf("underlying writer was touched: status=%d body=%q", underlying.status, underlying.body.String())
	}
}

func TestFallbackFileDownloadStreams(t *testing.T) {
	// End-to-end through FallbackHandler: a multi-MB file must download
	// byte-identically (correctness of the streaming pass-through on real
	// transport).
	h, st, _ := newFallbackTestServer(t)
	alice := createTestUser(t, st)

	bob, err := st.CreateUser(context.Background(), "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	// Create chat and upload a 3 MiB file.
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/chats", alice.Token, `{"type":"private","withUserId":"`+bob.ID+`"}`))
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201 for chat, got %d: %s", rec.Code, rec.Body.String())
	}

	chatID, _ := decodeBody(t, rec)["chat"].(map[string]any)["id"].(string)

	payload := make([]byte, 3<<20)
	for i := range payload {
		payload[i] = byte(i % 251)
	}

	var bodyBuf bytes.Buffer
	writer := multipart.NewWriter(&bodyBuf)

	part, err := writer.CreateFormFile("file", "big.bin")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := part.Write(payload); err != nil {
		t.Fatal(err)
	}

	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/files/upload", &bodyBuf)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+alice.Token)

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201 for upload, got %d: %s", rec.Code, rec.Body.String())
	}

	fileID, _ := decodeBody(t, rec)["file"].(map[string]any)["id"].(string)
	if fileID == "" {
		t.Fatal("expected file id")
	}

	// Attach the file to a message so it becomes downloadable.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/chats/"+chatID+"/messages", alice.Token,
		`{"id":"big-msg","text":"big file","fileIDs":["`+fileID+`"]}`))
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201 for message, got %d: %s", rec.Code, rec.Body.String())
	}

	// Download through the fallback chain and verify byte identity.
	dl := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/files/"+fileID, http.NoBody)
	dl.Header.Set("Authorization", "Bearer "+alice.Token)

	dlRec := httptest.NewRecorder()
	h.ServeHTTP(dlRec, dl)

	if dlRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for download, got %d: %s", dlRec.Code, dlRec.Body.String())
	}

	if got := dlRec.Body.Bytes(); !bytes.Equal(got, payload) {
		t.Fatalf("downloaded %d bytes, want %d identical bytes", len(got), len(payload))
	}
}

// TestTransportSSEReturnsWhenHubCloses is the mechanism behind closing the hub
// before Shutdown. An open event stream never goes idle on its own, so without
// this the graceful-shutdown drain blocks until its deadline on every deploy.

// TestTransportSSEReturnsWhenHubCloses is the mechanism behind closing the hub
// before Shutdown. An open event stream never goes idle on its own, so without
// this the graceful-shutdown drain blocks until its deadline on every deploy.
func TestTransportSSEReturnsWhenHubCloses(t *testing.T) {
	transport, hub := newTransportTestServerWithHub(t, nil)

	// No deadline on the request: only the hub closing may end it.
	req := httptest.NewRequestWithContext(
		context.Background(), http.MethodGet, "/api/events?connectionId=close-test", http.NoBody,
	)

	// Signal on the first write instead of sleeping. runSSE registers the
	// connection before writing the connected event, so the first write is a
	// deterministic point at which the connection exists.
	rec := &signallingRecorder{ResponseRecorder: httptest.NewRecorder(), wrote: make(chan struct{})}

	done := make(chan struct{})

	go func() {
		defer close(done)

		transport.Handler().ServeHTTP(rec, req)
	}()

	select {
	case <-rec.wrote:
	case <-time.After(5 * time.Second):
		t.Fatal("the SSE handler never started writing; the connection was not registered")
	}

	hub.Close()

	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the SSE handler did not return after the hub was closed; shutdown would stall")
	}

	if !strings.Contains(rec.Body.String(), "event: connected") {
		t.Fatalf("expected the connected event before teardown, got: %q", rec.Body.String())
	}
}

// signallingRecorder closes a channel on the first write, so a test can wait
// for the handler to reach that point instead of guessing with a sleep.
//
// It deliberately does not declare Flush. runSSE needs an http.Flusher and
// would reject a non-streaming request with 500 "streaming unsupported" before
// writing anything, but the embedded *httptest.ResponseRecorder already
// implements Flush, so the method is promoted and the interface is satisfied.

func TestIsCallSignalMutation(t *testing.T) {
	cases := []struct {
		method string
		path   string
		want   bool
	}{
		{http.MethodPost, "/api/calls", true},
		{http.MethodPost, "/api/calls/c1/accept", true},
		{http.MethodPost, "/api/calls/c1/reject", true},
		{http.MethodPost, "/api/calls/c1/hangup", true},
		{http.MethodPost, "/api/calls/c1/ice", true},
		{http.MethodGet, "/api/calls/current", false},
		{http.MethodPost, "/api/callsettings", false},
		{http.MethodGet, "/api/calls/c1/ice", false},
	}

	for _, tc := range cases {
		req := httptest.NewRequestWithContext(context.Background(), tc.method, tc.path, http.NoBody)
		if got := isCallSignalMutation(req); got != tc.want {
			t.Errorf("isCallSignalMutation(%s %s) = %v, want %v", tc.method, tc.path, got, tc.want)
		}
	}
}

func TestCallSignalLimitKeyUsesTheToken(t *testing.T) {
	rl := &RateLimiters{Extractor: ratelimit.NewClientIPExtractor(nil)}
	req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/calls/c1/ice", http.NoBody)
	req.RemoteAddr = "192.0.2.1:1234"
	req.Header.Set("Authorization", "Bearer aaa")

	key := rl.limitKey(req)
	if key == rl.Extractor.ClientIP(req) {
		t.Fatalf("call signal key = %q, want a token key", key)
	}

	req.Header.Set("Authorization", "Bearer bbb")
	if rl.limitKey(req) == key {
		t.Fatal("different tokens must not share a budget")
	}

	other := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/calls/current", http.NoBody)
	other.RemoteAddr = req.RemoteAddr
	if got := rl.limitKey(other); got != rl.Extractor.ClientIP(other) {
		t.Fatalf("current-call read key = %q, want the IP", got)
	}
}

func TestCallSignalPerIPLimitSurvivesTokenRotation(t *testing.T) {
	rl := &RateLimiters{
		Extractor:    ratelimit.NewClientIPExtractor(nil),
		CallSignal:   ratelimit.New(100, time.Minute, 10000),
		CallSignalIP: ratelimit.New(1, time.Minute, 10000),
	}
	transport := newTransportTestServerWithRL(t, rl)
	t.Cleanup(func() {
		rl.CallSignal.Close()
		rl.CallSignalIP.Close()
	})

	for i := range 2 {
		req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/calls/c1/ice", strings.NewReader(`{}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer token-"+strconv.Itoa(i))
		rec := httptest.NewRecorder()

		transport.Handler().ServeHTTP(rec, req)

		if i == 0 && rec.Code == http.StatusTooManyRequests {
			t.Fatalf("first request was limited: %s", rec.Body.String())
		}
		if i == 1 && rec.Code != http.StatusTooManyRequests {
			t.Fatalf("second request = %d, want 429 despite a fresh token: %s", rec.Code, rec.Body.String())
		}
	}
}

// BB5 pin: the SSE stream must emit the same CORS headers as the normal
// path (one shared helper, not a divergent duplicate) so a cross-origin
// browser client can read Retry-After on 429s.
func TestSSEStreamEmitsSharedCORSHeaders(t *testing.T) {
	h, _, _ := newFallbackTestServer(t)

	ts := httptest.NewServer(h)
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/events?connectionId=cors-pin-conn", http.NoBody)
	if err != nil {
		t.Fatal(err)
	}

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("stream status = %d, want 200", resp.StatusCode)
	}

	if got := resp.Header.Get("Access-Control-Allow-Origin"); got != "*" {
		t.Errorf("Access-Control-Allow-Origin = %q, want * (same as the normal path)", got)
	}

	if got := resp.Header.Get("Access-Control-Expose-Headers"); got != "Retry-After" {
		t.Errorf("Access-Control-Expose-Headers = %q, want Retry-After (same as the normal path)", got)
	}

	if got := resp.Header.Get("Access-Control-Max-Age"); got != "" {
		t.Errorf("Access-Control-Max-Age = %q on the stream, want empty (preflight=false path)", got)
	}
}

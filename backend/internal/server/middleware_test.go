package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"

	"fast_chat/config"
	"fast_chat/federation"
	"fast_chat/internal/httputil"
	"fast_chat/model"
	"fast_chat/ratelimit"
	"fast_chat/service"
	"fast_chat/sse"
	"fast_chat/store"
	"fast_chat/transport"
)

func newTestRateLimiter(limit int, window time.Duration) *ratelimit.RateLimiter {
	rl := ratelimit.New(limit, window, 10000)

	// Stop the background cleanup loop in tests so its 1-second tick
	// does not race with assertions.
	rl.Close()

	return rl
}

func TestRateLimiterAllowsUnderLimit(t *testing.T) {
	t.Parallel()

	rl := newTestRateLimiter(3, time.Minute)

	for i := range 3 {
		if !rl.Allow("1.2.3.4") {
			t.Fatalf("call %d: allow returned false under the limit", i+1)
		}
	}
}

func TestRateLimiterBlocksOverLimit(t *testing.T) {
	t.Parallel()

	rl := newTestRateLimiter(3, time.Minute)

	for i := range 3 {
		if !rl.Allow("1.2.3.4") {
			t.Fatalf("call %d: should be allowed", i+1)
		}
	}

	if rl.Allow("1.2.3.4") {
		t.Fatal("fourth call must be rejected")
	}
}

func TestRateLimiterIsolatesClients(t *testing.T) {
	t.Parallel()

	rl := newTestRateLimiter(2, time.Minute)

	if !rl.Allow("a") || !rl.Allow("a") {
		t.Fatal("a: under-limit calls should be allowed")
	}

	if rl.Allow("a") {
		t.Fatal("a: third call must be rejected")
	}

	if !rl.Allow("b") {
		t.Fatal("b: should not be affected by a's rate limit")
	}
}

func TestRateLimiterResetsAfterWindow(t *testing.T) {
	t.Parallel()

	rl := newTestRateLimiter(2, 50*time.Millisecond)

	if !rl.Allow("1.2.3.4") || !rl.Allow("1.2.3.4") {
		t.Fatal("two calls under the limit should be allowed")
	}

	if rl.Allow("1.2.3.4") {
		t.Fatal("third call inside the window must be rejected")
	}

	time.Sleep(80 * time.Millisecond)

	if !rl.Allow("1.2.3.4") {
		t.Fatal("after the window the limit must reset")
	}
}

func TestRateLimiterConcurrent(t *testing.T) {
	t.Parallel()

	rl := newTestRateLimiter(100, time.Minute)

	var wg sync.WaitGroup

	allowed := make(chan bool, 200)

	for range 200 {
		wg.Go(func() {
			allowed <- rl.Allow("shared")
		})
	}

	wg.Wait()
	close(allowed)

	var count int
	for ok := range allowed {
		if ok {
			count++
		}
	}

	if count != 100 {
		t.Fatalf("expected exactly 100 allowed calls under concurrent load, got %d", count)
	}
}

// TestRequestLogMiddlewarePreservesFlusher guards against the statusWriter
// wrapper dropping http.Flusher: the SSE stream type-asserts it and would
// fail with 500 "streaming unsupported" behind the logging middleware.
func TestRequestLogMiddlewarePreservesFlusher(t *testing.T) {
	streamed := false
	h := requestLogMiddleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		flusher, ok := w.(http.Flusher)
		if !ok {
			t.Error("ResponseWriter lost http.Flusher behind requestLogMiddleware")
			w.WriteHeader(http.StatusInternalServerError)
			return
		}

		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("hello"))
		flusher.Flush()
		streamed = true
	}))

	rec := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/events", nil)
	h.ServeHTTP(rec, req)

	if !streamed {
		t.Fatal("handler did not reach the streaming path")
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if rec.Body.String() != "hello" {
		t.Errorf("unexpected body %q", rec.Body.String())
	}
	if !rec.Flushed {
		t.Error("expected the flush to reach the underlying writer")
	}
}

// TestFullMiddlewareChainIntegration exercises the exact outer middleware
// chain assembled in main() (request ID → request log → security headers →
// CORS → general rate limit → SPA fallback) on top of the Huma transport with
// its infra-mux fallback. It verifies cross-cutting concerns on real traffic.
func TestFullMiddlewareChainIntegration(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}

	if err := db.AutoMigrate(
		&model.User{}, &model.Session{}, &model.Chat{}, &store.ChatMember{},
		&model.Message{}, &model.MessageReaction{}, &model.ReactionDeletion{}, &model.ChatPin{}, &model.UserBlock{}, &model.UserDevice{}, &model.Thread{}, &model.File{},
		&model.MessageFile{}, &model.DeletedMessage{},
		&model.DeletedChat{}, &model.PushSubscription{},
		&model.MessageReadStatus{}, &model.FederationOp{}, &model.FederationCursor{},
	); err != nil {
		t.Fatal(err)
	}

	cfg := &config.Config{
		Server:  config.ServerConfig{Domain: "localhost:8080", Port: 8080},
		CORS:    config.CORSConfig{Origin: "*"},
		Auth:    config.AuthConfig{TokenExpiry: time.Hour, TokenExpiryWarning: 5 * time.Minute},
		Uploads: config.UploadsConfig{Dir: t.TempDir()},
	}

	hub := sse.NewHub(time.Minute)
	st := store.New(db)
	svc := service.New(st, cfg, hub, nil)

	key, err := federation.LoadOrGenerateKeys(filepath.Join(t.TempDir(), "fed.key"))
	if err != nil {
		t.Fatal(err)
	}

	fm := federation.New(key, cfg.Server.Domain, "http", 5, false)
	api := transport.New(&transport.Deps{
		Hub:           hub,
		Store:         st,
		Svc:           svc,
		Cfg:           cfg,
		FedManager:    fm,
		FedClient:     federation.NewClient(fm, cfg.Server.Domain, "http", 5, false),
		PushPublicKey: func() (string, bool) { return "", false },
	})

	// A fake built frontend so the SPA fallback is active for this test.
	staticDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(staticDir, "index.html"),
		[]byte("<!doctype html><html><body><div id=\"root\"></div></body></html>"), 0o600); err != nil {
		t.Fatal(err)
	}

	infraMux := http.NewServeMux()
	infraMux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		httputil.WriteJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})

	rl := newTestRateLimiter(7, time.Minute)
	extractor := ratelimit.NewClientIPExtractor(nil)

	root := httputil.RequestIDMiddleware(
		requestLogMiddleware(
			securityHeadersMiddleware(extractor)(
				corsMiddleware("*")(
					rateLimitMiddleware(rl, extractor)(
						spaFallbackMiddleware(staticDir)(api.FallbackHandler(infraMux)),
					),
				),
			),
		),
	)

	do := func(path string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, path, http.NoBody)
		req.Header.Set("X-Request-ID", "integration-req-1")
		root.ServeHTTP(rec, req)

		return rec
	}

	// Migrated API: Huma serves /api/config with all cross-cutting headers.
	rec := do("/api/config")
	if rec.Code != http.StatusOK {
		t.Fatalf("api/config: expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	if got := rec.Header().Get("X-Request-ID"); got != "integration-req-1" {
		t.Errorf("X-Request-ID = %q, want incoming id echoed", got)
	}

	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "*" {
		t.Errorf("CORS header = %q", got)
	}

	for _, header := range []string{"X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy", "X-XSS-Protection"} {
		if rec.Header().Get(header) == "" {
			t.Errorf("missing security header %s", header)
		}
	}

	// The crypto library of the interface needs the WebAssembly: without
	// it the browser refuses to compile the module and the client cannot
	// generate the keys of the account.
	csp := rec.Header().Get("Content-Security-Policy")
	if !strings.Contains(csp, "script-src 'self' 'wasm-unsafe-eval'") {
		t.Errorf("Content-Security-Policy = %q, want the WebAssembly allowed", csp)
	}

	// Legacy mux fallback: health probes stay reachable.
	rec = do("/healthz")
	if rec.Code != http.StatusOK {
		t.Fatalf("healthz: expected 200, got %d", rec.Code)
	}

	if got := rec.Header().Get("X-Request-ID"); got != "integration-req-1" {
		t.Errorf("healthz X-Request-ID = %q", got)
	}

	// With a built frontend present, backend routes still win over the SPA
	// shell: /docs must be the API documentation, not the React app.
	rec = do("/docs")
	if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), "root") {
		t.Fatalf("/docs must serve the docs page, not the SPA shell (code=%d)", rec.Code)
	}

	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "elements-api") {
		t.Fatalf("/docs missing elements-api markup: %s", rec.Body.String())
	}

	// Unknown client-side paths fall back to the SPA shell.
	rec = do("/chats/42")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "root") {
		t.Fatalf("SPA fallback broken: code=%d body=%s", rec.Code, rec.Body.String())
	}

	// General rate limit trips the whole chain: 3 allowed, the 4th is 429.
	for range 3 {
		if rec := do("/api/config"); rec.Code != http.StatusOK {
			t.Fatalf("expected 200 within limit, got %d", rec.Code)
		}
	}

	if rec := do("/api/config"); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 after limit, got %d: %s", rec.Code, rec.Body.String())
	}
}

// The strict transport security header is only sent on a secure connection.
// The typical deployment terminates TLS at a reverse proxy, so the scheme
// comes from the header of a trusted proxy.
func TestStrictTransportSecurityFollowsTheForwardedScheme(t *testing.T) {
	handler := securityHeadersMiddleware(ratelimit.NewClientIPExtractor([]string{"10.0.0.0/8"}))(
		http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusOK)
		}),
	)

	do := func(remoteAddr, forwardedProto string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/", http.NoBody)
		req.RemoteAddr = remoteAddr

		if forwardedProto != "" {
			req.Header.Set("X-Forwarded-Proto", forwardedProto)
		}

		handler.ServeHTTP(rec, req)

		return rec
	}

	// A trusted proxy that reports https.
	if got := do("10.1.2.3:1234", "https").Header().Get("Strict-Transport-Security"); got == "" {
		t.Error("expected the strict transport security header behind a trusted proxy")
	}

	// A trusted proxy that reports plain http.
	if got := do("10.1.2.3:1234", "http").Header().Get("Strict-Transport-Security"); got != "" {
		t.Errorf("strict transport security header on a plain connection: %q", got)
	}

	// An untrusted peer cannot claim a secure connection.
	if got := do("203.0.113.7:1234", "https").Header().Get("Strict-Transport-Security"); got != "" {
		t.Errorf("strict transport security header from an untrusted peer: %q", got)
	}
}

// deadlineRecorder records the write deadline a handler asked for.
type deadlineRecorder struct {
	*httptest.ResponseRecorder
	deadline time.Time
	set      bool
}

func (r *deadlineRecorder) SetWriteDeadline(deadline time.Time) error {
	r.deadline = deadline
	r.set = true

	return nil
}

// An ordinary response gets a finite write deadline; the SSE stream must not,
// or every event stream would be cut.
func TestWriteDeadlineMiddlewareSkipsOnlyTheEventStream(t *testing.T) {
	plain := &deadlineRecorder{ResponseRecorder: httptest.NewRecorder()}
	handler := writeDeadlineMiddleware(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))

	handler.ServeHTTP(plain, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/chats", http.NoBody))

	if !plain.set {
		t.Fatal("an ordinary response must get a write deadline")
	}
	if until := time.Until(plain.deadline); until <= 0 || until > responseWriteTimeout {
		t.Fatalf("deadline in %v, want within %v", until, responseWriteTimeout)
	}

	stream := &deadlineRecorder{ResponseRecorder: httptest.NewRecorder()}

	handler.ServeHTTP(stream, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/events?connectionId=x", http.NoBody))

	if stream.set {
		t.Fatal("the event stream must not get a write deadline")
	}
}

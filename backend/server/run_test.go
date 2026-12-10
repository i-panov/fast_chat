package server

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"

	"fast_chat/calls"
	"fast_chat/config"
	"fast_chat/federation"
	"fast_chat/model"
	"fast_chat/ratelimit"
	"fast_chat/service"
	"fast_chat/sse"
	"fast_chat/store"
	"fast_chat/transport"
)

// TestShutdownEndsCallsBeforeTheHub covers the order of the shutdown for the
// calls: the clients have to receive the final state, and after the hub is
// closed no event is delivered any more.
func TestShutdownEndsCallsBeforeTheHub(t *testing.T) {
	dir := t.TempDir()

	db, err := gorm.Open(sqlite.Open(filepath.Join(dir, "t.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}

	if err := db.AutoMigrate(
		&model.User{}, &model.Session{}, &model.Chat{}, &store.ChatMember{},
		&model.Message{}, &model.Thread{}, &model.File{},
		&model.MessageFile{}, &model.DeletedMessage{},
		&model.DeletedChat{}, &model.PushSubscription{},
		&model.MessageReadStatus{}, &model.FederationOp{}, &model.FederationCursor{},
	); err != nil {
		t.Fatal(err)
	}

	st := store.New(db)

	hub := sse.NewHub(time.Minute)
	cfg := &config.Config{
		Server: config.ServerConfig{Domain: "localhost:8080", Port: 8080},
		CORS:   config.CORSConfig{Origin: "*"},
	}
	svc := service.New(st, cfg, hub, nil)

	callManager := calls.NewManager(st.OfflineSince)
	svc.SetCallManager(callManager)

	call, err := callManager.CreateCall("alice:localhost:8080", "bob:localhost:8080", "chat-1", "offer")
	if err != nil {
		t.Fatal(err)
	}

	// A connection of one of the participants, so the ending reaches it.
	conn := hub.Register("conn-1")
	if err := hub.AuthenticateSession("conn-1", "alice:localhost:8080", "", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}

	deps := shutdownDeps{
		server:   &http.Server{Addr: ":0"},
		hub:      hub,
		store:    st,
		limiters: newLimiters(testConfig()),
		calls:    callManager,
		budget:   time.Second,
	}

	shutdown(context.Background(), &deps)

	stored, ok := callManager.Get(call.ID)
	if !ok {
		t.Fatal("the call is gone")
	}

	if stored.State != calls.StateEnded {
		t.Fatalf("state = %q, want ended", stored.State)
	}

	select {
	case event := <-conn.Channel:
		if event.Event != "call_ended" {
			t.Fatalf("event = %q, want call_ended", event.Event)
		}
	default:
		t.Fatal("the ending did not reach the hub")
	}
}

// TestShutdownDrainsWithAnOpenSSEStream covers the shutdown order that broke
// graceful restarts. An open event stream never becomes idle, so draining with
// one still attached blocks until the deadline expires. Closing the hub first
// makes the handler return, so the drain completes immediately.
func TestShutdownDrainsWithAnOpenSSEStream(t *testing.T) {
	dir := t.TempDir()

	db, err := gorm.Open(sqlite.Open(filepath.Join(dir, "t.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}

	if err := db.AutoMigrate(
		&model.User{}, &model.Session{}, &model.Chat{}, &store.ChatMember{},
		&model.Message{}, &model.Thread{}, &model.File{},
		&model.MessageFile{}, &model.DeletedMessage{},
		&model.DeletedChat{}, &model.PushSubscription{},
		&model.MessageReadStatus{}, &model.FederationOp{}, &model.FederationCursor{},
	); err != nil {
		t.Fatal(err)
	}

	st := store.New(db)

	cfg := &config.Config{
		Server: config.ServerConfig{Domain: "localhost:8080", Port: 8080},
		CORS:   config.CORSConfig{Origin: "*"},
		Auth:   config.AuthConfig{TokenExpiry: 24 * time.Hour, TokenExpiryWarning: 5 * time.Minute},
	}

	hub := sse.NewHub(time.Minute)
	svc := service.New(st, cfg, hub, nil)

	fedKey, err := federation.LoadOrGenerateKeys(filepath.Join(dir, "keys"))
	if err != nil {
		t.Fatal(err)
	}

	fedManager := federation.New(fedKey, "localhost:8080", "http", 1, false)
	fedClient := federation.NewClient(fedManager, "localhost:8080", "http", 1, false)

	tr := transport.New(&transport.Deps{
		Hub: hub, Store: st, Svc: svc, Cfg: cfg,
		FedManager: fedManager, FedClient: fedClient,
	})

	// A real listener, so Shutdown has a non-idle connection to drain.
	srv := httptest.NewServer(tr.Handler())

	// Close must not block: if the stream is still attached (the failure this
	// test guards), a plain srv.Close would wait on it forever.
	t.Cleanup(func() {
		srv.CloseClientConnections()

		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()

		_ = srv.Config.Shutdown(ctx)
	})

	// Signalled once the client has seen the connected event, which the
	// handler writes only after registering the connection. That makes this a
	// deterministic point to start the shutdown from, unlike a sleep.
	//
	// The channel carries an error rather than being closed, so a failed read
	// is not reported as a connection that never appeared.
	streamReady := make(chan error, 1)
	streamDone := make(chan struct{})

	go func() {
		defer close(streamDone)

		resp, err := http.Get(srv.URL + "/api/events?connectionId=shutdown-test") //nolint:noctx // short-lived test client
		if err != nil {
			streamReady <- fmt.Errorf("opening the stream: %w", err)

			return
		}

		defer resp.Body.Close()

		buf := make([]byte, 512)

		if _, err := resp.Body.Read(buf); err != nil {
			streamReady <- fmt.Errorf("reading the first SSE event: %w", err)
		} else {
			streamReady <- nil
		}

		// Read until the server closes the stream.
		_, _ = io.Copy(io.Discard, resp.Body)
	}()

	select {
	case err := <-streamReady:
		if err != nil {
			t.Fatalf("the SSE stream did not deliver its first event: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the SSE stream produced nothing at all; the connection was not registered")
	}

	// Live limiters, as in main: shutdown closes each one exactly once, so
	// they must not be pre-closed the way newTestRateLimiter leaves them.
	rl := &limiters{
		general:    ratelimit.New(1, time.Minute, 1000),
		sendCode:   ratelimit.New(1, time.Minute, 1000),
		verifyCode: ratelimit.New(1, time.Minute, 1000),
		register:   ratelimit.New(1, time.Minute, 1000),
		sseAuth:    ratelimit.New(1, time.Minute, 1000),
	}

	done := make(chan struct{})

	go func() {
		defer close(done)

		shutdown(context.Background(), &shutdownDeps{
			server:     srv.Config,
			hub:        hub,
			fedManager: fedManager,
			fedClient:  fedClient,
			store:      st,
			limiters:   rl,
			budget:     5 * time.Second,
		})
	}()

	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("shutdown did not complete while an SSE stream was open")
	}

	select {
	case <-streamDone:
	case <-time.After(2 * time.Second):
		t.Fatal("the SSE stream outlived the shutdown")
	}
}

// TestServeUntilSignalFailsFastOnABindConflict covers the process that starts
// without ever listening. The failure used to be logged inside the serving
// goroutine and runServer then waited on a signal forever, so a port already in
// use left a live process holding the SQLite file and reporting a healthy PID
// while nothing answered on it.
func TestServeUntilSignalFailsFastOnABindConflict(t *testing.T) {
	// Occupy a port so the bind below cannot succeed.
	occupied, err := (&net.ListenConfig{}).Listen(context.Background(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}

	defer occupied.Close()

	// The teardown runs on this path too, so it needs the same dependencies
	// production hands it.
	dir := t.TempDir()
	st := newTestStore(t, dir)
	hub := sse.NewHub(time.Minute)

	defer hub.Close()

	fedManager, fedClient := newTestFederation(t, dir)

	// Nothing ever signals: the old code would block here indefinitely.
	quit := make(chan os.Signal)

	done := make(chan error, 1)

	addr := occupied.Addr().String()

	go func() {
		done <- serveUntilSignal(
			func() error { return http.ListenAndServe(addr, http.NotFoundHandler()) },
			&shutdownDeps{
				server:     &http.Server{Addr: addr, Handler: http.NotFoundHandler()},
				hub:        hub,
				fedManager: fedManager,
				fedClient:  fedClient,
				store:      st,
				limiters:   newLimiters(testConfig()),
				budget:     2 * time.Second,
			},
			quit,
		)
	}()

	select {
	case err := <-done:
		if err == nil {
			t.Fatal("serveUntilSignal returned nil after failing to bind; the caller would keep running as a zombie")
		}

		if !errors.Is(err, syscall.EADDRINUSE) {
			t.Errorf("err = %v, want it to wrap EADDRINUSE", err)
		}

		if !strings.Contains(err.Error(), occupied.Addr().String()) {
			t.Errorf("err = %q, want it to name the address it could not bind", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("serveUntilSignal never returned: the bind failure was swallowed and the process waited for a signal")
	}
}

// TestServeUntilSignalReturnsNilOnShutdown is the other half: a normal stop
// must not look like a failure, or the process would exit non-zero on every
// deploy.
func TestServeUntilSignalReturnsNilOnShutdown(t *testing.T) {
	listener, err := (&net.ListenConfig{}).Listen(context.Background(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}

	dir := t.TempDir()
	st := newTestStore(t, dir)
	hub := sse.NewHub(time.Minute)

	defer hub.Close()

	fedManager, fedClient := newTestFederation(t, dir)

	srv := &http.Server{Handler: http.NotFoundHandler()}

	done := make(chan error, 1)

	go func() {
		done <- serveUntilSignal(func() error { return srv.Serve(listener) }, &shutdownDeps{
			server:     srv,
			hub:        hub,
			fedManager: fedManager,
			fedClient:  fedClient,
			store:      st,
			limiters:   newLimiters(testConfig()),
			budget:     2 * time.Second,
		}, make(chan os.Signal))
	}()

	// Wait for the listener to come up, then stop it the way a signal would.
	go func() {
		for range 100 {
			if conn, err := (&net.Dialer{}).DialContext(context.Background(), "tcp", listener.Addr().String()); err == nil {
				_ = conn.Close()

				break
			}

			time.Sleep(10 * time.Millisecond)
		}

		_ = srv.Close()
	}()

	select {
	case err := <-done:
		if err != nil {
			t.Errorf("a normal shutdown reported a failure: %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("serveUntilSignal never returned after the listener was closed")
	}
}

// testConfig is the minimal config the shutdown paths need.
func testConfig() *config.Config {
	return &config.Config{
		Server: config.ServerConfig{Domain: "localhost:8080", Port: 8080},
		CORS:   config.CORSConfig{Origin: "*"},
		Auth:   config.AuthConfig{TokenExpiry: 24 * time.Hour, TokenExpiryWarning: 5 * time.Minute},
		RateLimits: config.RateLimitsConfig{
			General:    config.RateLimitConfig{Limit: 600, Window: time.Minute},
			SendCode:   config.RateLimitConfig{Limit: 5, Window: time.Minute},
			VerifyCode: config.RateLimitConfig{Limit: 5, Window: time.Minute},
			Register:   config.RateLimitConfig{Limit: 5, Window: time.Hour},
		},
	}
}

// TestCloseAllClosesEveryLimiter guards the shutdown path: every
// ratelimit.New spawns a background cleanup goroutine, so a limiter missing
// from closeAll leaks forever. The case list must stay in sync with the
// limiters struct; the type-count guard below fails if a *RateLimiter field
// is added without extending both closeAll and this test.
func TestCloseAllClosesEveryLimiter(t *testing.T) {
	lm := newLimiters(testConfig())

	cases := []struct {
		name string
		rl   *ratelimit.RateLimiter
	}{
		{"general", lm.general},
		{"sendCode", lm.sendCode},
		{"verifyCode", lm.verifyCode},
		{"register", lm.register},
		{"sseAuth", lm.sseAuth},
		{"botAPI", lm.botAPI},
		{"botManage", lm.botManage},
		{"profile", lm.profile},
		{"groupCall", lm.groupCall},
		{"callSignal", lm.callSignal},
		{"callSignalIP", lm.callSignalIP},
	}

	// Guard without magic: count the *RateLimiter fields by type only
	// (reading types needs no unsafe) and compare with the case list.
	limiterType := reflect.TypeFor[*ratelimit.RateLimiter]()
	limiterStruct := reflect.TypeFor[limiters]()
	want := 0
	for field := range limiterStruct.Fields() {
		if field.Type == limiterType {
			want++
		}
	}
	if want != len(cases) {
		t.Fatalf("limiters struct has %d *RateLimiter fields, test checks %d: update closeAll and this test", want, len(cases))
	}

	lm.closeAll()
	lm.closeAll() // Idempotent: the second call must not panic.

	for _, tc := range cases {
		if tc.rl == nil {
			t.Errorf("%s limiter is nil", tc.name)
			continue
		}
		select {
		case <-tc.rl.Closed():
			// Closed as expected.
		default:
			t.Errorf("%s limiter was not closed by closeAll", tc.name)
		}
	}

	var nilLimiters *limiters
	nilLimiters.closeAll() // A nil receiver must not panic.
}

// newTestStore opens a file-backed store with the production schema applied.
func newTestStore(t *testing.T, dir string) *store.Store {
	t.Helper()

	db, err := gorm.Open(sqlite.Open(filepath.Join(dir, "t.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}

	if err := db.AutoMigrate(
		&model.User{}, &model.Session{}, &model.Chat{}, &store.ChatMember{},
		&model.Message{}, &model.Thread{}, &model.File{},
		&model.MessageFile{}, &model.DeletedMessage{},
		&model.DeletedChat{}, &model.PushSubscription{},
		&model.MessageReadStatus{}, &model.FederationOp{}, &model.FederationCursor{},
	); err != nil {
		t.Fatal(err)
	}

	return store.New(db)
}

// newTestFederation builds the federation pair with keys in dir, which the
// teardown closes.
func newTestFederation(t *testing.T, dir string) (*federation.Manager, *federation.Client) {
	t.Helper()

	fedKey, err := federation.LoadOrGenerateKeys(filepath.Join(dir, "keys"))
	if err != nil {
		t.Fatal(err)
	}

	return federation.New(fedKey, "localhost:8080", "http", 1, false),
		federation.NewClient(federation.New(fedKey, "localhost:8080", "http", 1, false), "localhost:8080", "http", 1, false)
}

// An in-memory database has no directory: the process working directory must
// keep its mode.
func TestPrepareDatabaseDirLeavesInMemoryAlone(t *testing.T) {
	dir := t.TempDir()

	// A directory mode the chmod would have changed.
	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatal(err)
	}

	wd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(dir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(wd) })

	if err := prepareDatabaseDir(dbInMemoryPath); err != nil {
		t.Fatalf("prepareDatabaseDir(:memory:) = %v", err)
	}

	info, err := os.Stat(dir)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o755 {
		t.Fatalf("the working directory mode changed to %o", info.Mode().Perm())
	}
}

// A file database gets its own directory, created private.
func TestPrepareDatabaseDirTightensTheDataDirectory(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")

	if err := prepareDatabaseDir(filepath.Join(dir, "fastchat.db")); err != nil {
		t.Fatalf("prepareDatabaseDir = %v", err)
	}

	info, err := os.Stat(dir)
	if err != nil {
		t.Fatal(err)
	}

	if info.Mode().Perm() != 0o700 {
		t.Fatalf("data directory mode = %o, want 700", info.Mode().Perm())
	}
}

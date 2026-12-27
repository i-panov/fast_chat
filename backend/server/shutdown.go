package server

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"fast_chat/calls"
	"fast_chat/config"
	"fast_chat/federation"
	"fast_chat/ratelimit"
	"fast_chat/sse"
	"fast_chat/store"
)

// limiters groups the rate limiters from creation to teardown. They travel
// together and five of the entries share one type, so passing them as a
// positional list would let a misordering compile and close the wrong limiter.
type limiters struct {
	general      *ratelimit.RateLimiter
	sendCode     *ratelimit.RateLimiter
	verifyCode   *ratelimit.RateLimiter
	register     *ratelimit.RateLimiter
	sseAuth      *ratelimit.RateLimiter
	sseOpen      *ratelimit.RateLimiter
	botAPI       *ratelimit.RateLimiter
	botManage    *ratelimit.RateLimiter
	profile      *ratelimit.RateLimiter
	groupCall    *ratelimit.RateLimiter
	callSignal   *ratelimit.RateLimiter
	callSignalIP *ratelimit.RateLimiter
}

func newLimiters(cfg *config.Config) *limiters {
	return &limiters{
		general:    ratelimit.New(cfg.RateLimits.General.Limit, cfg.RateLimits.General.Window, 10000),
		sendCode:   ratelimit.New(cfg.RateLimits.SendCode.Limit, cfg.RateLimits.SendCode.Window, 10000),
		verifyCode: ratelimit.New(cfg.RateLimits.VerifyCode.Limit, cfg.RateLimits.VerifyCode.Window, 10000),
		register:   ratelimit.New(cfg.RateLimits.Register.Limit, cfg.RateLimits.Register.Window, 10000),
		sseAuth:    ratelimit.New(60, time.Minute, 10000),
		sseOpen:    ratelimit.New(30, time.Minute, 10000),
		botAPI:     ratelimit.New(120, time.Minute, 10000),
		// Creating a bot occupies a globally unique username, so the owner
		// mutations share the same tight budget as the auth endpoints.
		botManage: ratelimit.New(10, time.Minute, 10000),
		// A rename costs every co-member a cached-chat rewrite, so the
		// profile sits on the same tight budget as the bot mutations.
		profile: ratelimit.New(10, time.Minute, 10000),
		// Join/key hit the SFU admin API and fan out to the whole chat.
		groupCall: ratelimit.New(30, time.Minute, 10000),
		// Signaling fans out to one peer and is keyed per token. A call
		// trickles dozens of ICE candidates, so the budget is wider than
		// the mutation one but still bounds a runaway client.
		callSignal: ratelimit.New(120, time.Minute, 10000),
		// The per-IP cap of the same routes. It is wider than the token
		// budget because several devices behind one NAT may share it, but
		// it still bounds a client that rotates Authorization headers.
		callSignalIP: ratelimit.New(600, time.Minute, 10000),
	}
}

// closeAll stops every limiter's background cleanup. Called once, at shutdown.
// Every field of the struct must be listed here: each ratelimit.New spawns a
// background goroutine, so a missing entry leaks forever.
// TestCloseAllClosesEveryLimiter fails if the struct gains a *RateLimiter
// field that the test does not check. Nil receivers and nil entries are
// skipped so tests with partial deps do not panic.
func (l *limiters) closeAll() {
	if l == nil {
		return
	}

	all := []*ratelimit.RateLimiter{
		l.general, l.sendCode, l.verifyCode, l.register,
		l.sseAuth, l.sseOpen, l.botAPI, l.botManage, l.profile, l.groupCall,
		l.callSignal, l.callSignalIP,
	}
	for _, rl := range all {
		if rl != nil {
			rl.Close()
		}
	}
}

// shutdownDeps carries everything the shutdown sequence needs. The order of
// shutdown depends on it, so the fields are named: a positional list of twelve
// arguments, five of them the same type, is easy to get wrong silently.
type shutdownDeps struct {
	server     *http.Server
	hub        *sse.Hub
	fedManager *federation.Manager
	fedClient  *federation.Client
	store      *store.Store
	limiters   *limiters
	calls      *calls.Manager
	budget     time.Duration
	// stopWorkers cancels the background workers, workers waits for them to
	// finish. They touch the database, so they have to be stopped before the
	// store is closed.
	stopWorkers context.CancelFunc
	workers     *sync.WaitGroup
}

// runServer blocks until SIGINT/SIGTERM, then tears everything down.
//
// A failure to bind is returned rather than logged: the caller cannot do
// anything useful with a process that never served a request but is still
// running, holding the SQLite file and reporting a live PID to whatever
// supervises it. Signalling is what ends this, and a container that gets
// SIGTERM on a failed deploy would otherwise look like a healthy start.
func runServer(deps *shutdownDeps) error {
	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)

	return serveUntilSignal(deps.server.ListenAndServe, deps, quit)
}

// serveUntilSignal runs the listener and returns once a signal arrives or the
// listener fails. Either way it tears down first, so a bind failure releases the
// resources that were already acquired.
//
// serve is a parameter so a test can drive a real listener it controls,
// instead of racing for a free port.
func serveUntilSignal(serve func() error, deps *shutdownDeps, quit <-chan os.Signal) error {
	slog.Info("server starting", "addr", deps.server.Addr)

	serveErr := make(chan error, 1)

	go func() {
		if err := serve(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			serveErr <- err

			return
		}

		// The listener closed without an error: Shutdown was called.
		serveErr <- nil
	}()

	var serveFailure error

	select {
	case <-quit:
		slog.Info("shutdown signal received")
	case serveFailure = <-serveErr:
		slog.Error("server stopped before serving", "err", serveFailure)
	}

	shutdown(context.Background(), deps)

	if serveFailure != nil {
		return fmt.Errorf("listen on %s: %w", deps.server.Addr, serveFailure)
	}

	return nil
}

// shutdown drains in-flight work and releases resources. The order matters:
//
//   - the SSE hub goes first, because an open event stream never goes idle on
//     its own. Draining with one still attached blocks until the deadline
//     expires on every deploy.
//   - the federation client wait is bounded, so a peer that stalls a request
//     cannot hold the process past the deadline already spent draining.
//
// The context is a parameter rather than a field, and the sequence is a
// separate function so it can be exercised in a test with a real server and a
// real stream.
func shutdown(ctx context.Context, deps *shutdownDeps) {
	if deps == nil {
		return
	}

	slog.Info("shutting down server")

	deps.limiters.closeAll()

	// The calls end before the hub: the clients still have to receive the
	// final state, and after the hub is closed no event is delivered.
	if deps.calls != nil {
		deps.calls.Close()
	}

	// Closing each connection channel makes runSSE return immediately.
	if deps.hub != nil {
		deps.hub.Close()
	}

	drainCtx, cancel := context.WithTimeout(ctx, deps.budget)
	defer cancel()

	// Stop accepting connections and drain in-flight handlers first so no
	// new federated requests can be queued while we wait for the
	// background federation requests to finish below.
	var drainErr error
	if deps.server != nil {
		drainErr = deps.server.Shutdown(drainCtx)
	}

	// The background workers touch the database, so they have to be stopped
	// before the store is closed. The wait is bounded by the drain budget.
	if deps.stopWorkers != nil {
		deps.stopWorkers()
	}

	workersDone := make(chan struct{})

	go func() {
		if deps.workers != nil {
			deps.workers.Wait()
		}

		close(workersDone)
	}()

	workersErr := waitFor(drainCtx, workersDone)

	if deps.fedManager != nil {
		deps.fedManager.Close()
	}

	var waitErr error
	if deps.fedClient != nil {
		waitErr = deps.fedClient.CloseWaitContext(drainCtx)
	}

	if deps.store != nil {
		if workersErr != nil {
			// Closing sql.DB under a still-running worker produces a burst of
			// "database is closed" errors and can interrupt a transaction.
			// The process exits immediately after this; let the OS reclaim it.
			slog.Error("skipping store close while background workers are still running", "err", workersErr)
		} else {
			deps.store.Close()
		}
	}

	if drainErr != nil {
		slog.Error("server forced to shutdown with requests still in flight", "err", drainErr)
	}

	if workersErr != nil {
		slog.Warn("background workers still running at shutdown", "err", workersErr)
	}

	if waitErr != nil {
		slog.Warn("federated requests still running at shutdown", "err", waitErr)
	}

	slog.Info("server stopped")
}

// waitFor waits for a channel to be closed, or for the context to be done.
func waitFor(ctx context.Context, done <-chan struct{}) error {
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

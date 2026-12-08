package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"fast_chat/calls"
	"fast_chat/config"
	"fast_chat/federation"
	"fast_chat/internal/filestage"
	"fast_chat/internal/httputil"
	"fast_chat/push"
	"fast_chat/ratelimit"
	"fast_chat/service"
	"fast_chat/sse"
	"fast_chat/store"
	"fast_chat/transport"
)

const (
	// federationOutboxInterval is how often the queued federation operations
	// are delivered to their peers.
	federationOutboxInterval = 5 * time.Second
	// federationCatchupInterval is how often the peers are polled for the
	// messages they have for this server.
	federationCatchupInterval = 30 * time.Second
	// callSweepInterval is how often the calls that cannot go on are ended.
	callSweepInterval = 30 * time.Second

	// groupCallReconcileInterval repairs active group calls whose webhook was
	// lost. One minute keeps a stale "call in progress" badge short-lived
	// without adding noticeable load.
	groupCallReconcileInterval = time.Minute
)

func corsMiddleware(origin string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			// "*" is kept for backward compatibility (tests/dev); a missing
			// or malformed origin sets no header instead of an empty one.
			// A "*" origin with credentials never works in the browser, so
			// production must set the exact frontend origin.
			if origin == "*" || config.IsValidCORSOrigin(origin) {
				w.Header().Set("Access-Control-Allow-Origin", origin)
			}
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
			addVaryOrigin(w)

			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)

				return
			}

			next.ServeHTTP(w, r)
		})
	}
}

// addVaryOrigin marks responses as varying by Origin so shared caches do not
// serve one origin's CORS answer to another.
func addVaryOrigin(w http.ResponseWriter) {
	for _, v := range w.Header().Values("Vary") {
		for part := range strings.SplitSeq(v, ",") {
			if strings.EqualFold(strings.TrimSpace(part), "Origin") {
				return
			}
		}
	}

	w.Header().Add("Vary", "Origin")
}

// contentSecurityPolicy is the policy of the served interface.
//
// The script and the style sources stay on the server: the interface is a
// bundled application, it loads no third-party code. The style attribute is
// allowed because the component library sets inline styles. The map tiles
// come from the OpenStreetMap servers, and blob:/data: cover the object
// URLs of the decrypted attachments and the inline images.
//
// blob: must stay in connect-src: decryption fetches the ciphertext object
// URL (a local blob) before decrypting it, and the waveform reader reads the
// decrypted audio the same way. Without it every encrypted image, video and
// audio failed with "could not load" while a plaintext file download worked.
// media-src is needed for the <video>/<audio> elements that play a decrypted
// blob: without it they fall back to default-src 'self' and stay silent.
//
// The WebAssembly of the crypto library needs its own source: without
// 'wasm-unsafe-eval' the browser refuses to compile the module and the
// client cannot generate the keys of the account.
//
// The tile origin is listed in both img-src and connect-src. The map draws
// the tiles as images, but a request handled by the Service Worker is a
// fetch and is checked against the policy of the worker: with connect-src
// limited to 'self' the tiles were refused and the maps stayed empty.
const mapTileOrigin = "https://*.tile.openstreetmap.org"

const contentSecurityPolicy = "default-src 'self'; " +
	"script-src 'self' 'wasm-unsafe-eval'; " +
	"style-src 'self' 'unsafe-inline'; " +
	"img-src 'self' data: blob: " + mapTileOrigin + "; " +
	"media-src 'self' blob:; " +
	"font-src 'self' data:; " +
	"connect-src 'self' blob: " + mapTileOrigin + "; " +
	"worker-src 'self' blob:; " +
	"manifest-src 'self'; " +
	"object-src 'none'; " +
	"base-uri 'self'; " +
	"form-action 'self'; " +
	"frame-ancestors 'none'"

// contentSecurityPolicyForSources extends connect-src with the validated
// origins the browser has to reach. It is used for the dev CORS origin and
// for the LiveKit WebSocket/HTTP origin, so a remote SFU is not cut off by
// 'self'. Invalid sources are ignored, so a malformed value cannot inject
// into the header.
func contentSecurityPolicyForSources(sources ...string) string {
	var extra strings.Builder
	seen := make(map[string]struct{}, len(sources))

	for _, source := range sources {
		if !validConnectSource(source) {
			continue
		}
		if _, ok := seen[source]; ok {
			continue
		}
		seen[source] = struct{}{}
		extra.WriteString(" ")
		extra.WriteString(source)
	}

	if extra.Len() == 0 {
		return contentSecurityPolicy
	}

	return strings.Replace(contentSecurityPolicy, "connect-src 'self'", "connect-src 'self'"+extra.String(), 1)
}

// validConnectSource accepts an absolute origin with no path, query, fragment
// or credentials. Both HTTP(S) and WebSocket schemes are valid CSP sources.
func validConnectSource(source string) bool {
	parsed, err := url.Parse(source)
	if err != nil || parsed.Host == "" || parsed.User != nil {
		return false
	}
	if parsed.Path != "" && parsed.Path != "/" {
		return false
	}
	if parsed.RawQuery != "" || parsed.Fragment != "" {
		return false
	}

	switch parsed.Scheme {
	case "http", "https", "ws", "wss":
		return true
	default:
		return false
	}
}

// liveKitConnectSources returns the CSP sources of the configured LiveKit
// public URL. The client opens a WebSocket for signalling and may use the
// matching HTTPS origin for its validation request, so both are allowed.
func liveKitConnectSources(rawURL string) []string {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || parsed.Host == "" || parsed.User != nil {
		return nil
	}
	if parsed.Path != "" && parsed.Path != "/" {
		return nil
	}
	if parsed.RawQuery != "" || parsed.Fragment != "" {
		return nil
	}

	switch parsed.Scheme {
	case "wss":
		return []string{"wss://" + parsed.Host, "https://" + parsed.Host}
	case "ws":
		return []string{"ws://" + parsed.Host, "http://" + parsed.Host}
	default:
		return nil
	}
}

func securityHeadersMiddleware(ipExtractor *ratelimit.ClientIPExtractor, sources ...string) func(http.Handler) http.Handler {
	csp := contentSecurityPolicyForSources(sources...)

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w.Header().Set("X-Frame-Options", "DENY")
			w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
			w.Header().Set("X-XSS-Protection", "0")
			w.Header().Set("Content-Security-Policy", csp)

			// The header is only meaningful on a secure connection. The
			// typical deployment terminates TLS at a reverse proxy, so the
			// scheme is taken from the header of a trusted proxy.
			if requestIsHTTPS(r, ipExtractor) {
				w.Header().Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
			}

			next.ServeHTTP(w, r)
		})
	}
}

// requestIsHTTPS reports whether the request reached the server over TLS.
//
// Behind a reverse proxy the TLS connection ends at the proxy and the server
// sees plain HTTP, so the scheme comes from X-Forwarded-Proto. The header is
// only believed when the direct peer is a configured proxy: otherwise a client
// could claim a secure connection it does not have.
func requestIsHTTPS(r *http.Request, ipExtractor *ratelimit.ClientIPExtractor) bool {
	if r.TLS != nil {
		return true
	}

	if !ipExtractor.IsTrustedProxy(r) {
		return false
	}

	proto := r.Header.Get("X-Forwarded-Proto")
	if idx := strings.Index(proto, ","); idx >= 0 {
		proto = proto[:idx]
	}

	return strings.EqualFold(strings.TrimSpace(proto), "https")
}

// rateLimitMiddleware counts every request — including CORS preflights, which
// sit behind it in the chain — so an anonymous OPTIONS flood cannot bypass the
// general bucket.
func rateLimitMiddleware(rl *ratelimit.RateLimiter, ipExtractor *ratelimit.ClientIPExtractor) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ip := ipExtractor.ClientIP(r)
			if !rl.Allow(ip) {
				httputil.WriteRateLimited(w, rl.Window())

				return
			}

			next.ServeHTTP(w, r)
		})
	}
}

const (
	// responseWriteTimeout bounds one ordinary response. The server-wide
	// WriteTimeout has to stay 0 for the SSE stream, so without a per-response
	// deadline a client that opens a file download and stops reading pins the
	// goroutine and its descriptor until the process restarts.
	responseWriteTimeout = 30 * time.Minute
	// sseStreamPath is exempt from the write deadline: an event stream lives
	// for hours by design.
	sseStreamPath = "/api/events"
)

// writeDeadlineMiddleware gives every response except the SSE stream an
// absolute write deadline (see responseWriteTimeout).
func writeDeadlineMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, sseStreamPath) {
			if err := http.NewResponseController(w).SetWriteDeadline(time.Now().Add(responseWriteTimeout)); err != nil {
				slog.Debug("cannot set response write deadline", "path", r.URL.Path, "err", err)
			}
		}

		next.ServeHTTP(w, r)
	})
}

// errHijackNotSupported is returned when a handler behind requestLogMiddleware
// tries to hijack a connection whose writer cannot be hijacked.
var errHijackNotSupported = errors.New("statusWriter: underlying writer does not support hijacking")

// requestLogMiddleware records method, path, status, duration, and client IP for
// every request. It logs at Info level for success (status < 400) and Warn for
// client/server errors, giving operators a complete traffic trail via slog.
func requestLogMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()

		// Capture the response status without buffering the whole body.
		wrapped := &statusWriter{ResponseWriter: w}
		next.ServeHTTP(wrapped, r)

		elapsed := time.Since(start)
		id := httputil.GetRequestID(r.Context())

		level := slog.LevelInfo
		if wrapped.status >= http.StatusBadRequest {
			level = slog.LevelWarn
		}

		slog.LogAttrs(
			r.Context(),
			level,
			"request completed",
			slog.String("method", r.Method),
			slog.String("path", r.URL.Path),
			slog.Int("status", wrapped.status),
			slog.Duration("duration", elapsed),
			slog.String("remote_addr", r.RemoteAddr),
			slog.String("request_id", id),
		)
	})
}

// statusWriter intercepts WriteHeader calls so the middleware can read the final
// status code after the handler has finished.
//
// It forwards the optional interfaces of the underlying writer (Flusher,
// Hijacker, Pusher, CloseNotifier, ReaderFrom) so handlers behind the logging
// middleware keep working: without this the SSE stream would fail its
// http.Flusher assertion and hijacked transports (websockets) would break.
type statusWriter struct {
	http.ResponseWriter
	status int
}

func (s *statusWriter) WriteHeader(code int) {
	s.status = code
	s.ResponseWriter.WriteHeader(code)
}

// Write ensures the status defaults to 200 if the handler only wrote a body
// without an explicit WriteHeader — otherwise we'd log status 0.
func (s *statusWriter) Write(payload []byte) (int, error) {
	if s.status == 0 {
		s.status = http.StatusOK
	}

	// Middleware passthrough: the body is produced by downstream handlers (JSON
	// via httputil.WriteJSON or file streaming); this wrapper only forwards
	// bytes so status logging sees them.
	// codeql[go/reflected-xss]
	return s.ResponseWriter.Write(payload)
}

// Flush forwards flush calls to the underlying writer. Without this, handlers
// that type-assert http.Flusher (the SSE stream does) would break behind the
// logging middleware.
func (s *statusWriter) Flush() {
	if s.status == 0 {
		s.status = http.StatusOK
	}

	if f, ok := s.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// Hijack forwards websocket-style hijacking to the underlying writer.
func (s *statusWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	if h, ok := s.ResponseWriter.(http.Hijacker); ok {
		return h.Hijack()
	}

	return nil, nil, errHijackNotSupported
}

// Push forwards HTTP/2 server push to the underlying writer.
func (s *statusWriter) Push(target string, opts *http.PushOptions) error {
	if p, ok := s.ResponseWriter.(http.Pusher); ok {
		return p.Push(target, opts)
	}

	return http.ErrNotSupported
}

// CloseNotify forwards client-close notification to the underlying writer.
// The CloseNotifier interface is deprecated in favour of Request.Context,
// but forwarding it is the only way to keep handlers that still assert it
// working behind the logging middleware.
//
//nolint:staticcheck // intentional compat forwarding of a deprecated interface
func (s *statusWriter) CloseNotify() <-chan bool {
	if n, ok := s.ResponseWriter.(http.CloseNotifier); ok {
		return n.CloseNotify()
	}

	return nil
}

// ReadFrom forwards sendfile-style copies to the underlying writer when it
// supports them.
func (s *statusWriter) ReadFrom(src io.Reader) (int64, error) {
	if rf, ok := s.ResponseWriter.(io.ReaderFrom); ok {
		return rf.ReadFrom(src)
	}

	return io.Copy(s.ResponseWriter, src)
}

// Unwrap returns the underlying writer for http.ResponseController.
func (s *statusWriter) Unwrap() http.ResponseWriter {
	return s.ResponseWriter
}

// newHumaTransport mounts the Huma v2 transport (all /api/* domains) in front
// of the infra mux and returns the combined handler. Only health probes and
// the federation well-known endpoint live on the infra mux.
func newTransport(
	infraMux *http.ServeMux,
	hub *sse.Hub,
	st *store.Store,
	svc *service.Service,
	cfg *config.Config,
	fedManager *federation.Manager,
	fedClient *federation.Client,
	pushService *push.Service,
	ipExtractor *ratelimit.ClientIPExtractor,
	rl *limiters,
) http.Handler {

	humaAPI := transport.New(&transport.Deps{
		Hub:           hub,
		Store:         st,
		Svc:           svc,
		Cfg:           cfg,
		FedManager:    fedManager,
		FedClient:     fedClient,
		PushPublicKey: func() (string, bool) { return pushService.PublicKey(), true },
		Version:       version,
		Commit:        commit,
		RateLimiters: &transport.RateLimiters{
			Extractor:    ipExtractor,
			SendCode:     rl.sendCode,
			VerifyCode:   rl.verifyCode,
			Register:     rl.register,
			SSEAuth:      rl.sseAuth,
			BotAPI:       rl.botAPI,
			BotManage:    rl.botManage,
			Profile:      rl.profile,
			GroupCall:    rl.groupCall,
			CallSignal:   rl.callSignal,
			CallSignalIP: rl.callSignalIP,
		},
	})

	return humaAPI.FallbackHandler(infraMux)
}

// registerRoutes wires the infra routes (health probes, federation
// well-known) onto the mux.
// keyStatus is the shared health-probe JSON key.
const keyStatus = "status"

// dbInMemoryPath is the SQLite DSN for a throwaway in-memory database.
const dbInMemoryPath = ":memory:"

func registerRoutes(
	mux *http.ServeMux,
	fedManager *federation.Manager,
	st *store.Store,
) {

	// Health probes: no auth and no per-route rate limiter (used by
	// orchestrators). The global rl.general still applies at the outer layer.
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		httputil.WriteJSON(w, http.StatusOK, map[string]string{keyStatus: "ok"})
	})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		if err := st.Ping(r.Context()); err != nil {
			slog.Error("readiness check failed", "err", err)
			httputil.WriteJSON(w, http.StatusServiceUnavailable, map[string]string{
				keyStatus: "error",
				"message": "database unavailable",
			})

			return
		}

		httputil.WriteJSON(w, http.StatusOK, map[string]string{keyStatus: "ready"})
	})

	// All /api/* domains are served by the Huma v2 transport (see humaAPI):
	// auth, SSE, config, users/keys, push, chats, messages, threads, files,
	// typing, sync, and the federated server-to-server endpoints.

	// Well-known endpoint (no auth, public key for federation)
	mux.HandleFunc("GET /.well-known/fast-chat", fedManager.WellKnownHandler)
}

var (
	version = "dev"
	commit  = "none"
)

//nolint:funlen // startup wiring is intentionally linear.
func main() {
	configPath := flag.String("config", "", "path to config file (required)")
	showVersion := flag.Bool("version", false, "print version and exit")

	flag.Parse()

	if *showVersion {
		fmt.Fprintf(os.Stdout, "fastchat %s (commit %s)\n", version, commit) //nolint:errcheck // best-effort: failure is not actionable
		os.Exit(0)
	}

	if *configPath == "" {
		fmt.Fprintln(os.Stderr, "FATAL: --config flag is required")
		os.Exit(1)
	}

	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{
		Level: slog.LevelInfo,
	})))

	cfg, err := config.Load(*configPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "FATAL: Failed to load config: %v\n", err)
		os.Exit(1)
	}

	warnAboutICE(cfg)
	if len(cfg.Server.TrustedProxies) == 0 && cfg.Server.PublicDomain != "" {
		slog.Warn("server.trusted_proxies is empty while a public domain is configured: " +
			"X-Forwarded-For is ignored, so every client behind the proxy shares one rate-limit bucket")
	}

	// The database holds session tokens (hashed) and message history: only
	// the owner may list the directory.
	if err := prepareDatabaseDir(cfg.Database.Path); err != nil {
		slog.Error("failed to prepare the data directory", "err", err)
		os.Exit(1)
	}

	// Directory mode is deliberate least privilege: 0700/0750 gives the owner
	// rwx (or r-x for group) on a directory; anything below strips the execute
	// bit and breaks path traversal. The rule targets file modes.
	// nosemgrep: go.lang.correctness.permissions.incorrect-default-permission
	if err := os.MkdirAll(cfg.Uploads.Dir, 0o750); err != nil {
		slog.Error("failed to create upload directory", "err", err)
		os.Exit(1)
	}
	//nolint:gosec // a directory needs the execute bit; 0750 is restrictive
	// nosemgrep: go.lang.correctness.permissions.incorrect-default-permission -- a directory needs the execute bit
	if err := os.Chmod(cfg.Uploads.Dir, 0o750); err != nil {
		slog.Warn("failed to tighten upload directory permissions", "err", err)
	}

	// Abandoned stage files (.upload-*.tmp) are left by crashed uploads;
	// sweep them at startup so they do not accumulate forever.
	sweepUploadTempFiles(cfg.Uploads.Dir)

	// Directory mode is deliberate least privilege: 0700/0750 gives the owner
	// rwx (or r-x for group) on a directory; anything below strips the execute
	// bit and breaks path traversal. The rule targets file modes.
	// nosemgrep: go.lang.correctness.permissions.incorrect-default-permission
	if err := os.MkdirAll(cfg.Push.KeyPath, 0o700); err != nil {
		slog.Error("failed to create push keys directory", "err", err)
		os.Exit(1)
	}

	// Create the SQLite file with owner-only mode before the driver does:
	// the default 0666&~umask is world-readable on a permissive system.
	if cfg.Database.Path != "" && cfg.Database.Path != dbInMemoryPath {
		dbFile, fileErr := os.OpenFile(cfg.Database.Path, os.O_CREATE|os.O_RDWR, 0o600)
		if fileErr != nil {
			slog.Error("failed to create database file", "err", fileErr)
			os.Exit(1)
		}
		if closeErr := dbFile.Close(); closeErr != nil {
			slog.Warn("failed to close database file handle", "err", closeErr)
		}
		if chmodErr := os.Chmod(cfg.Database.Path, 0o600); chmodErr != nil {
			slog.Warn("failed to tighten database file permissions", "err", chmodErr)
		}
	}

	db, err := store.InitDB(cfg.Database.Path)
	if err != nil {
		slog.Error("failed to initialize database", "err", err)
		os.Exit(1)
	}

	fedKey, err := federation.LoadOrGenerateKeys(cfg.Federation.KeyPath)
	if err != nil {
		slog.Error("failed to load federation keys", "err", err)
		os.Exit(1)
	}

	fedManager := federation.New(fedKey, cfg.Server.Domain, cfg.Federation.Scheme, cfg.Federation.Timeout, cfg.Federation.AllowPrivateAddresses)

	st := store.New(db)

	onPushExpired := func(endpoint string) {
		// The endpoint is a capability URL: log its hash, never the value.
		slog.Info("removing expired push subscription", "endpoint", push.HashEndpoint(endpoint))

		if err := st.DeletePushSubscriptionByEndpoint(context.Background(), endpoint); err != nil {
			slog.Warn("failed to remove expired push subscription", "err", err)
		}
	}

	pushService, err := push.NewService(cfg.Push.VAPIDSubject, cfg.Push.KeyPath, onPushExpired)
	if err != nil {
		slog.Error("failed to initialize push service", "err", err)
		os.Exit(1)
	}

	hub := sse.NewHub(service.TypingThrottleInterval * 5)
	svc := service.New(st, cfg, hub, pushService)
	if err := svc.SyncConfiguredAdmins(context.Background()); err != nil {
		slog.Error("failed to apply the configured administrators", "err", err)
		os.Exit(1)
	}
	if _, _, err := svc.EnsureMasterBot(context.Background()); err != nil {
		slog.Error("failed to initialize master bot", "err", err)
		os.Exit(1)
	}
	fedClient := federation.NewClient(fedManager, cfg.Server.Domain, cfg.Federation.Scheme, cfg.Federation.Timeout, cfg.Federation.AllowPrivateAddresses)

	// The calls live in memory: the registry knows the state of the ongoing
	// conversations, the presence of the participants and when a call has to
	// end.
	callManager := calls.NewManager(st.OfflineSince)
	svc.SetCallManager(callManager)

	// Group calls hand media to the SFU directly; the backend only mints
	// join tokens and controls the room. A bad admin URL fails the start
	// instead of the first join.
	if cfg.LiveKit.Enabled {
		liveKitAdmin, err := calls.NewLiveKitSDK(cfg.LiveKit.URL, cfg.LiveKit.APIKey, cfg.LiveKit.APISecret)
		if err != nil {
			slog.Error("failed to configure the LiveKit admin client", "err", err)
			os.Exit(1)
		}
		svc.SetLiveKitAdmin(liveKitAdmin)
	}

	// The federation operations are queued in the database and delivered by a
	// worker: an operation that cannot be delivered right now is retried
	// until the peer accepts it, instead of being lost with the request.
	fedClient.SetOutbox(st)
	svc.SetFederationClient(fedClient)

	workerCtx, stopWorkers := context.WithCancel(context.Background())
	// The in-memory verification codes are cleaned by a worker too: its loop
	// must stop before the store is closed like every other background loop.
	st.StartCodeCleanup(workerCtx, time.Minute)
	workers := startWorkers(workerCtx, fedClient, svc, callManager)
	workers.Go(func() {
		svc.RunBotPresence(workerCtx, time.Minute)
	})

	ipExtractor := ratelimit.NewClientIPExtractor(cfg.Server.TrustedProxies)

	rl := newLimiters(cfg)

	mux := http.NewServeMux()
	registerRoutes(mux, fedManager, st)

	// The Huma v2 transport serves every /api/* domain; only health probes
	// and the well-known endpoint remain on the infra mux.
	humaAPI := newTransport(mux, hub, st, svc, cfg, fedManager, fedClient,
		pushService, ipExtractor, rl)

	// Static file serving for production frontend build
	absStaticDir := resolveStaticDir(cfg.Server.StaticDir)

	server := newHTTPServer(cfg, humaAPI, absStaticDir, rl.general, ipExtractor)

	serveErr := runServer(&shutdownDeps{
		server:      server,
		hub:         hub,
		fedManager:  fedManager,
		fedClient:   fedClient,
		store:       st,
		limiters:    rl,
		calls:       callManager,
		budget:      30 * time.Second,
		stopWorkers: stopWorkers,
		workers:     workers,
	})
	if serveErr != nil {
		fmt.Fprintf(os.Stderr, "FATAL: %v\n", serveErr)
		os.Exit(1)
	}
}

// newHTTPServer builds the server with the middleware chain: the request id
// and the access log on the outside, then the security headers, the global
// rate limit, the per-response write deadline, the CORS answer and the
// application itself.
//
// WriteTimeout stays 0 because the SSE stream holds its response open for
// hours: any write deadline would kill every event stream on the first
// timeout. Ordinary responses get their bound from writeDeadlineMiddleware,
// and bodies are additionally capped per handler (MaxBytesReader,
// MaxBodyBytes).
func newHTTPServer(
	cfg *config.Config,
	handler http.Handler,
	staticDir string,
	generalLimiter *ratelimit.RateLimiter,
	ipExtractor *ratelimit.ClientIPExtractor,
) *http.Server {

	cspSources := []string{cfg.CORS.Origin}
	if cfg.LiveKit.Enabled {
		cspSources = append(cspSources, liveKitConnectSources(cfg.LiveKit.URL)...)
	}
	// A member of a federated group call joins the owner's SFU even when its
	// own LiveKit is disabled, so the operator can list those origins. A
	// malformed entry is reported instead of being dropped silently by the
	// CSP builder: the browser would otherwise block the SFU with no clue.
	for _, source := range cfg.LiveKit.ConnectSrc {
		if !validConnectSource(source) {
			slog.Warn("ignoring invalid livekit connect_src", "source", source)

			continue
		}
		cspSources = append(cspSources, source)
	}

	return &http.Server{
		Addr: net.JoinHostPort(cfg.Server.Host, strconv.Itoa(cfg.Server.Port)),
		Handler: httputil.RequestIDMiddleware(
			requestLogMiddleware(
				securityHeadersMiddleware(ipExtractor, cspSources...)(
					rateLimitMiddleware(generalLimiter, ipExtractor)(
						writeDeadlineMiddleware(
							corsMiddleware(cfg.CORS.Origin)(
								spaFallbackMiddleware(staticDir)(handler),
							),
						),
					),
				),
			),
		),
		ReadHeaderTimeout: 10 * time.Second,
		// The upload limit is 50 MiB, so a 30-second body deadline rejected
		// valid files on slow mobile links. A body deadline still matters
		// (slowloris), hence a generous finite value rather than zero.
		ReadTimeout: 5 * time.Minute,
		// Zero on purpose: the SSE stream must not be cut after a fixed
		// interval. Every other response gets its deadline from
		// writeDeadlineMiddleware instead.
		WriteTimeout: 0,
		IdleTimeout:  120 * time.Second,
	}
}

// prepareDatabaseDir creates the directory of the SQLite file and tightens it
// to owner-only. An in-memory database has no directory of its own:
// filepath.Dir(":memory:") is ".", and tightening the mode of the process
// working directory (often $HOME) is not ours to do.
func prepareDatabaseDir(path string) error {
	if path == dbInMemoryPath {
		return nil
	}

	dir := filepath.Dir(path)

	// nosemgrep: go.lang.correctness.permissions.incorrect-default-permission
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create data directory: %w", err)
	}
	// MkdirAll keeps the mode of an existing directory. Tighten it: the
	// database holds message history and hashed session tokens.
	//nolint:gosec // a directory needs the execute bit; 0700 is restrictive
	// nosemgrep: go.lang.correctness.permissions.incorrect-default-permission -- a directory needs the execute bit
	if err := os.Chmod(dir, 0o700); err != nil {
		slog.Warn("failed to tighten data directory permissions", "err", err)
	}

	return nil
}

// sweepUploadTempFiles removes crashed-upload leftovers (.upload-*.tmp)
// older than a day. Failures are warnings, not fatal: uploads work without
// the sweep, it only reclaims disk space.
func sweepUploadTempFiles(uploadsDir string) {
	removed, err := filestage.SweepStaleTempFiles(uploadsDir, 24*time.Hour)
	if err != nil {
		slog.Warn("failed to sweep stale upload temp files", "err", err)

		return
	}

	if removed > 0 {
		slog.Info("swept stale upload temp files", "removed", removed)
	}
}

// startWorkers launches the background workers and returns the group that
// waits for them.
func startWorkers(
	ctx context.Context,
	fedClient *federation.Client,
	svc *service.Service,
	callManager *calls.Manager,
) *sync.WaitGroup {

	var workers sync.WaitGroup

	workers.Go(func() {
		fedClient.RunOutbox(ctx, federationOutboxInterval)
	})

	workers.Go(func() {
		svc.RunFederationCatchup(ctx, federationCatchupInterval)
	})

	workers.Go(func() {
		callManager.Run(ctx, callSweepInterval)
	})

	workers.Go(func() {
		svc.RunSessionCleanup(ctx, time.Hour)
	})

	workers.Go(func() {
		svc.RunFileGC(ctx, 24*time.Hour)
	})

	// Reconcile is cheap and no-ops when LiveKit is disabled; a lost webhook
	// must not leave "call in progress" forever.
	workers.Go(func() {
		svc.RunGroupCallReconcile(ctx, groupCallReconcileInterval)
	})

	return &workers
}

// warnAboutICE reports a configuration that limits the calls: without a TURN
// server a part of the networks cannot connect at all, and a shared TURN
// password makes the relay usable by everyone who can open the site.
func warnAboutICE(cfg *config.Config) {
	if len(cfg.ICE.TURN) == 0 {
		slog.Warn("no TURN server configured: calls will not connect in networks behind a symmetric NAT")

		return
	}

	for _, server := range cfg.ICE.TURN {
		switch {
		case server.Secret != "":
			// The key of the TURN REST API stays on the server: every
			// client gets its own short-lived password.
		case server.Credential != "":
			slog.Warn("the TURN credentials are static and reach every authorized client: prefer the TURN REST API (coturn use-auth-secret)")
		default:
			slog.Warn("the TURN server has no credentials: anyone who learns its address can relay the media through it")
		}
	}
}

// limiters groups the rate limiters from creation to teardown. They travel
// together and five of the entries share one type, so passing them as a
// positional list would let a misordering compile and close the wrong limiter.
type limiters struct {
	general      *ratelimit.RateLimiter
	sendCode     *ratelimit.RateLimiter
	verifyCode   *ratelimit.RateLimiter
	register     *ratelimit.RateLimiter
	sseAuth      *ratelimit.RateLimiter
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
		l.sseAuth, l.botAPI, l.botManage, l.profile, l.groupCall,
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

	shutdown(deps, context.Background())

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
func shutdown(deps *shutdownDeps, ctx context.Context) {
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

	workersErr := waitFor(workersDone, drainCtx)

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
func waitFor(done <-chan struct{}, ctx context.Context) error {
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func resolveStaticDir(staticDir string) string {
	if staticDir == "" {
		return ""
	}

	absDir, err := filepath.Abs(staticDir)
	if err != nil {
		slog.Warn("invalid static_dir, skipping static file serving", "path", staticDir, "err", err)

		return ""
	}

	if info, statErr := os.Stat(absDir); statErr != nil || !info.IsDir() {
		slog.Warn("static_dir not found, skipping static file serving", "path", absDir)

		return ""
	}

	slog.Info("serving static files", "dir", absDir)

	return absDir
}

func spaFallbackMiddleware(staticDir string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			// HEAD is answered like GET: browsers and availability probes use
			// it, and a 404 for a client-side route is misleading.
			if staticDir == "" || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
				next.ServeHTTP(w, r)

				return
			}

			path := r.URL.Path
			// Backend-owned paths must reach their handlers; the SPA shell is
			// only for client-side routes. This list mirrors the routes owned
			// by the Huma transport (/api, /docs, /openapi) and the infra mux
			// (health probes, federation well-known).
			isBackend := path == "/api" || strings.HasPrefix(path, "/api/") ||
				strings.HasPrefix(path, "/.well-known/") ||
				path == "/docs" || strings.HasPrefix(path, "/docs/") ||
				path == "/openapi" || strings.HasPrefix(path, "/openapi/") ||
				path == "/openapi.json" || path == "/openapi.yaml" ||
				path == "/openapi-3.0.json" || path == "/openapi-3.0.yaml" ||
				path == "/healthz" ||
				path == "/readyz"

			if isBackend {
				next.ServeHTTP(w, r)

				return
			}

			// filepath.Clean on a rooted path collapses every ".." against the
			// virtual root, so the result can never escape staticDir and Join
			// keeps it contained.
			fullPath := filepath.Join(staticDir, filepath.Clean("/"+path))
			if info, err := os.Stat(fullPath); err == nil && !info.IsDir() { //nolint:gosec // path is cleaned against "/" above, so it stays inside staticDir
				http.ServeFile(w, r, fullPath) //nolint:gosec // same containment argument as the os.Stat call above

				return
			}

			// The shell itself must not be cached blindly: after a redeploy a
			// stale index.html points at asset files that no longer exist.
			w.Header().Set("Cache-Control", "no-cache")
			http.ServeFile(w, r, filepath.Join(staticDir, "index.html"))
		})
	}
}

package server

import (
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"fast_chat/config"
	"fast_chat/federation"
	"fast_chat/internal/httputil"
	"fast_chat/push"
	"fast_chat/ratelimit"
	"fast_chat/service"
	"fast_chat/sse"
	"fast_chat/store"
	"fast_chat/transport"
)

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
	version, commit string,
	buildNumber, webClientVersion string,
) http.Handler {

	humaAPI := transport.New(&transport.Deps{
		Hub:              hub,
		Store:            st,
		Svc:              svc,
		Cfg:              cfg,
		FedManager:       fedManager,
		FedClient:        fedClient,
		PushPublicKey:    func() (string, bool) { return pushService.PublicKey(), true },
		Version:          version,
		Commit:           commit,
		BuildNumber:      buildNumber,
		WebClientVersion: webClientVersion,
		RateLimiters: &transport.RateLimiters{
			Extractor:    ipExtractor,
			SendCode:     rl.sendCode,
			VerifyCode:   rl.verifyCode,
			Register:     rl.register,
			SSEAuth:      rl.sseAuth,
			SSEOpen:      rl.sseOpen,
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

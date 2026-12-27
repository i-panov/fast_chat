package server

import (
	"context"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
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

	// plannerStatsInterval is how often the planner-statistics worker checks
	// whether ANALYZE is due (a missing or stale pass, or a grown database).
	plannerStatsInterval = time.Hour
)

// dbInMemoryPath is the SQLite DSN for a throwaway in-memory database.
const dbInMemoryPath = ":memory:"

// Run wires every dependency and blocks until a shutdown signal.
// It returns the terminal failure instead of exiting so the caller
// decides the exit code.
//
//nolint:funlen // startup wiring
func Run(cfg *config.Config, version, commit, buildNumber, webClientVersion string) error {
	warnAboutICE(cfg)
	if len(cfg.Server.TrustedProxies) == 0 && cfg.Server.PublicDomain != "" {
		slog.Warn("server.trusted_proxies is empty while a public domain is configured: " +
			"X-Forwarded-For is ignored, so every client behind the proxy shares one rate-limit bucket")
	}

	// The database holds session tokens (hashed) and message history: only
	// the owner may list the directory.
	if err := prepareDatabaseDir(cfg.Database.Path); err != nil {
		return fmt.Errorf("prepare the data directory: %w", err)
	}

	// Directory mode is deliberate least privilege: 0700/0750 gives the owner
	// rwx (or r-x for group) on a directory; anything below strips the execute
	// bit and breaks path traversal. The rule targets file modes.
	// nosemgrep: go.lang.correctness.permissions.incorrect-default-permission
	if err := os.MkdirAll(cfg.Uploads.Dir, 0o750); err != nil {
		return fmt.Errorf("create upload directory: %w", err)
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
		return fmt.Errorf("create push keys directory: %w", err)
	}

	// Create the SQLite file with owner-only mode before the driver does:
	// the default 0666&~umask is world-readable on a permissive system.
	if cfg.Database.Path != "" && cfg.Database.Path != dbInMemoryPath {
		dbFile, fileErr := os.OpenFile(cfg.Database.Path, os.O_CREATE|os.O_RDWR, 0o600)
		if fileErr != nil {
			return fmt.Errorf("create database file: %w", fileErr)
		}
		if closeErr := dbFile.Close(); closeErr != nil {
			slog.Warn("failed to close database file handle", "err", closeErr)
		}
		if chmodErr := os.Chmod(cfg.Database.Path, 0o600); chmodErr != nil {
			slog.Warn("failed to tighten database file permissions", "err", chmodErr)
		}
	}

	db, err := store.InitDB(context.Background(), cfg.Database.Path)
	if err != nil {
		return fmt.Errorf("initialize database: %w", err)
	}

	fedKey, err := federation.LoadOrGenerateKeys(cfg.Federation.KeyPath)
	if err != nil {
		return fmt.Errorf("load federation keys: %w", err)
	}

	fedManager := federation.New(fedKey, cfg.Server.Domain, cfg.Federation.Scheme, cfg.Federation.Timeout, cfg.Federation.AllowPrivateAddresses)

	st := store.New(db)

	// Persist TOFU peer pins so they survive a restart and can be rotated
	// through the admin API.
	fedManager.SetStore(service.FederationStore(st.Repositories().Federation))
	if pins, err := st.ListPeerKeys(context.Background()); err == nil {
		m := make(map[string]string, len(pins))
		for _, pk := range pins {
			m[pk.Domain] = pk.PublicKey
		}
		fedManager.LoadPinnedKeys(m)
	}

	onPushExpired := func(endpoint string) {
		// The endpoint is a capability URL: log its hash, never the value.
		slog.Info("removing expired push subscription", "endpoint", push.HashEndpoint(endpoint))

		if err := st.DeletePushSubscriptionByEndpoint(context.Background(), endpoint); err != nil {
			slog.Warn("failed to remove expired push subscription", "err", err)
		}
	}

	pushService, err := push.NewService(push.ServiceOptions{
		Subject:   cfg.Push.VAPIDSubject,
		KeysDir:   cfg.Push.KeyPath,
		NtfyURL:   cfg.Push.NtfyURL,
		OnExpired: onPushExpired,
	})
	if err != nil {
		return fmt.Errorf("initialize push service: %w", err)
	}

	hub := sse.NewHub(service.TypingThrottleInterval * 5)
	svc := service.New(st, cfg, hub, pushService)
	fedManager.SetPolicy(svc.FederationPolicyAllowed)
	if err := svc.SyncConfiguredAdmins(context.Background()); err != nil {
		return fmt.Errorf("apply the configured administrators: %w", err)
	}
	if _, _, err := svc.EnsureMasterBot(context.Background()); err != nil {
		return fmt.Errorf("initialize master bot: %w", err)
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
			return fmt.Errorf("configure the LiveKit admin client: %w", err)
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
	workers := startWorkers(workerCtx, st, fedClient, svc, callManager)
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
		pushService, ipExtractor, rl, version, commit, buildNumber, webClientVersion)

	// Static file serving for production frontend build
	absStaticDir := resolveStaticDir(cfg.Server.StaticDir)

	server := newHTTPServer(cfg, humaAPI, absStaticDir, rl.general, ipExtractor)

	return runServer(&shutdownDeps{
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
}

// newHTTPServer builds the server with the middleware chain: the request id
// and the access log on the outside, then the security headers, the CORS
// answer, the global rate limit, the per-response write deadline and the
// application itself.
//
// CORS sits outside the rate limit on purpose: a 429 must still carry the
// CORS headers, or a cross-origin client cannot read it (not even its
// Retry-After). Preflights are answered by the CORS layer before they can
// reach the limiter, so an OPTIONS never spends the general budget.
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

	transferTimeout := config.TransferTimeout(cfg.Uploads.MaxFileBytes)
	return &http.Server{
		Addr: net.JoinHostPort(cfg.Server.Host, strconv.Itoa(cfg.Server.Port)),
		Handler: httputil.RequestIDMiddleware(
			requestLogMiddleware(
				securityHeadersMiddleware(ipExtractor, cspSources...)(
					corsMiddleware(cfg.CORS.Origin)(
						rateLimitMiddleware(generalLimiter, ipExtractor)(
							readDeadlineMiddleware(defaultReadTimeout, transferTimeout)(
								writeDeadlineMiddleware(transferTimeout)(
									spaFallbackMiddleware(staticDir)(handler),
								),
							),
						),
					),
				),
			),
		),
		ReadHeaderTimeout: 10 * time.Second,
		// Per-request body deadlines are set by readDeadlineMiddleware: a
		// normal JSON route gets two minutes, while a large upload gets the
		// upload-scaled budget. A global ReadTimeout at the upload budget let
		// any client dribble a tiny JSON body for half an hour.
		ReadTimeout: 0,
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
	st *store.Store,
	fedClient *federation.Client,
	svc *service.Service,
	callManager *calls.Manager,
) *sync.WaitGroup {

	var workers sync.WaitGroup

	// Planner statistics decide some of the delta plans; the first pass runs
	// right away, later ones follow the growth of the database.
	workers.Go(func() {
		st.RunPlannerStatistics(ctx, plannerStatsInterval)
	})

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

	workers.Go(func() {
		svc.RunSecretExpiry(ctx, 30*time.Second)
	})

	workers.Go(func() {
		svc.RunBotDataPrune(ctx, 10*time.Minute)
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

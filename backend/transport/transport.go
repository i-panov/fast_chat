// Package transport provides the Huma v2 HTTP API serving every /api/*
// domain. It sits in front of a small infra mux (health probes and the
// federation well-known endpoint) via the fallback handler.
package transport

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humachi"
	"github.com/go-chi/chi/v5"

	"fast_chat/config"
	"fast_chat/federation"
	"fast_chat/internal/feddomain"
	"fast_chat/internal/httputil"
	"fast_chat/ratelimit"
	"fast_chat/service"
	"fast_chat/sse"
	"fast_chat/store"
)

// Transport is the Huma v2 HTTP API serving all migrated domains.
type Transport struct {
	mux *chi.Mux
	api huma.API
}

// Deps carries the collaborators the Huma transport needs.
type Deps struct {
	Hub        *sse.Hub
	Store      *store.Store
	Svc        *service.Service
	Cfg        *config.Config
	FedManager *federation.Manager
	FedClient  *federation.Client
	// PushPublicKey reports the VAPID key; nil means push is not configured.
	PushPublicKey func() (string, bool)
	Version       string
	Commit        string
	// BuildNumber is the monotonic backend counter (backend/VERSION);
	// WebClientVersion is the frontend counter baked into this image
	// (frontend/VERSION). Both are served on /api/config so clients can
	// tell a stale bundle or an old server apart without guessing.
	BuildNumber      string
	WebClientVersion string
	RateLimiters     *RateLimiters
}

// New builds the Huma transport. The returned http.Handler must be wrapped by
// FallbackHandler to keep the infra mux (health probes, well-known)
// reachable.
func New(deps *Deps) *Transport {
	mux := chi.NewMux()

	if deps.RateLimiters != nil {
		mux.Use(rateLimitMiddleware(deps.RateLimiters))
	}

	// Mark genuine route misses so FallbackHandler can tell them apart from
	// migrated operations that legitimately answer 404/405.
	mux.NotFound(routeMiss(http.StatusNotFound))
	mux.MethodNotAllowed(routeMiss(http.StatusMethodNotAllowed))

	// Self-hosted API documentation (no third-party CDN) is opt-in: the spec
	// fingerprints the deployed API to unauthenticated clients.
	docsEnabled := deps.Cfg != nil && deps.Cfg.Server.DocsEnabled
	if docsEnabled {
		registerDocs(mux)
	}

	humaConfig := newHumaConfig("Fast Chat", "1.0.0")
	if !docsEnabled {
		humaConfig.OpenAPIPath = ""
		humaConfig.SchemasPath = ""
	}
	// Body limits: Huma's per-operation default (1MB) matches the pre-migration
	// maxBody wrapper; the upload operation overrides it with uploads.max_file_bytes.
	humaConfig.Components.SecuritySchemes = map[string]*huma.SecurityScheme{
		bearerScheme: {
			Type:         "http",
			Scheme:       "bearer",
			BearerFormat: "opaque",
		},
		federationScheme: {
			Type:        "apiKey",
			In:          "header",
			Name:        "X-Federation-Signature",
			Description: "Server-to-server federation RSA-SHA256 signature",
		},
	}
	api := humachi.New(mux, humaConfig)
	api.UseMiddleware(AuthMiddleware(deps.Store))
	api.UseMiddleware(FederatedAuthMiddleware(deps.FedManager))
	var ipExtractor *ratelimit.ClientIPExtractor
	if deps.RateLimiters != nil {
		ipExtractor = deps.RateLimiters.Extractor
	}
	api.UseMiddleware(requestStashMiddleware(ipExtractor))

	cfg := deps.Cfg
	apiCfg := &APIConfig{
		DebugEmail:       cfg.Email.DebugMode,
		Version:          deps.Version,
		Commit:           deps.Commit,
		BuildNumber:      deps.BuildNumber,
		WebClientVersion: deps.WebClientVersion,
	}
	transport := &Transport{mux: mux, api: api}
	transport.registerSSE(api, deps.Hub, deps.Store, deps.Svc, cfg)
	RegisterAuth(api, deps.Svc, deps.Store, deps.Hub, apiCfg)
	RegisterUsers(api, deps.Store, deps.Svc, deps.FedClient, cfg, apiCfg)
	RegisterICE(api, cfg)
	RegisterCalls(api, deps.Svc)
	RegisterGroupCalls(api, deps.Svc, cfg)
	RegisterPush(api, deps.Store, deps.Svc, deps.PushPublicKey, cfg.Push.NtfyURL)
	RegisterChats(api, deps.Svc, deps.FedClient, cfg)
	RegisterMessages(api, deps.Svc, deps.Store, deps.FedClient, cfg)
	RegisterFiles(api, deps.Store, deps.Svc, deps.FedClient, cfg)
	registerBots(api, deps.Store, deps.Svc, deps.FedClient, cfg)
	RegisterAdmin(api, deps.Svc)
	RegisterSync(api, deps.Svc)
	RegisterFederated(api, deps.Store, deps.Svc, deps.FedManager, cfg)

	return transport
}

// RateLimiters holds per-route rate limiters for auth endpoints.
type RateLimiters struct {
	Extractor  *ratelimit.ClientIPExtractor
	SendCode   *ratelimit.RateLimiter
	VerifyCode *ratelimit.RateLimiter
	Register   *ratelimit.RateLimiter
	SSEAuth    *ratelimit.RateLimiter
	SSEOpen    *ratelimit.RateLimiter
	BotAPI     *ratelimit.RateLimiter
	// BotManage limits the owner-facing bot mutations (create, token
	// rotation, delete). Creation is the expensive one: it writes two rows
	// and occupies a globally unique username.
	BotManage *ratelimit.RateLimiter
	// Profile limits the self-service profile writes. A rename fans an SSE
	// event out to every member of every shared chat, so a cheap request can
	// cost every co-member's client a cache rewrite.
	Profile *ratelimit.RateLimiter
	// GroupCall limits join and key publication: both hit the SFU admin API
	// and fan out SSE to the whole chat.
	GroupCall *ratelimit.RateLimiter
	// CallSignal limits the 1-1 signaling writes: start, accept, reject,
	// hangup and every ICE candidate. A candidate is fanned out over SSE to
	// the peer, so a cheap request can amplify. The limiter is keyed by the
	// bearer token when one is present, so devices behind one NAT do not
	// share a budget.
	CallSignal *ratelimit.RateLimiter
	// CallSignalIP is the coarse per-IP budget of the same routes. The
	// middleware runs before authentication, so a client can rotate the
	// Authorization header; this limiter keeps the total bounded regardless
	// of how many token buckets are invented.
	CallSignalIP *ratelimit.RateLimiter
}

// rateLimitMiddleware applies route-specific rate limits before the request
// reaches a Huma operation, mirroring the pre-migration per-route limiters.
// Non-matching routes pass through untouched.
//
// Request body size is capped by Huma's built-in MaxBodyBytes (1MB, matching
// the pre-migration maxBody wrapper); oversized bodies yield 413 instead of the
// pre-migration 400 — a documented deviation.
func rateLimitMiddleware(rl *RateLimiters) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if rejectBotAPI(rl, w, r) {
				return
			}

			// The token key cannot be trusted before authentication: a
			// client can send a fresh Authorization on every request. The
			// per-IP budget keeps the total bounded regardless.
			ipLimited := isCallSignalMutation(r) && rl.CallSignalIP != nil &&
				!rl.CallSignalIP.Allow(ratelimit.StableKey(rl.Extractor.ClientIP(r)))
			if ipLimited {
				httputil.WriteRateLimited(w, rl.CallSignalIP.Window())
				return
			}

			limiter := rl.limiterFor(r)
			if limiter != nil && !limiter.Allow(rl.limitKey(r)) {
				httputil.WriteRateLimited(w, limiter.Window())
				return
			}

			next.ServeHTTP(w, r)
		})
	}
}

// rejectBotAPI limits bot API tokens by hash and reports whether the request
// was rejected.
func rejectBotAPI(rl *RateLimiters, w http.ResponseWriter, r *http.Request) bool {
	if rl.BotAPI == nil || !strings.HasPrefix(r.URL.Path, "/api/bot-api/") {
		return false
	}
	token := bearerToken(r)
	if token == "" {
		return false
	}
	if rl.BotAPI.Allow(tokenHash(token)) {
		return false
	}
	httputil.WriteRateLimited(w, rl.BotAPI.Window())

	return true
}

// limitKey returns the budget key of a request. The call signaling routes are
// authenticated, so they use the token instead of the IP: several devices
// behind one NAT must not share one budget. A request without a token falls
// back to the IP and is rejected later by the handler.
func (rl *RateLimiters) limitKey(r *http.Request) string {
	if isCallSignalMutation(r) {
		if token := bearerToken(r); token != "" {
			return "call:" + tokenHash(token)
		}
	}

	return ratelimit.StableKey(rl.Extractor.ClientIP(r))
}

// bearerTokenValue extracts the credential from an Authorization header
// value. It is the single bearer-parsing helper for the package: the auth
// middleware is the reference semantics (TrimSpace after TrimPrefix, so
// "Bearer  x" authenticates), and the rate limiter and bot tokens must hash
// and look up the same credential string.
func bearerTokenValue(h string) string {
	return strings.TrimSpace(strings.TrimPrefix(h, "Bearer "))
}

func bearerToken(r *http.Request) string {
	return bearerTokenValue(r.Header.Get("Authorization"))
}

func tokenHash(token string) string {
	sum := sha256.Sum256([]byte(token))

	return hex.EncodeToString(sum[:])
}

// limiterFor picks the first matching limiter for the route. Later categories
// only run when the earlier ones do not match.
func (rl *RateLimiters) limiterFor(r *http.Request) *ratelimit.RateLimiter {
	if limiter := rl.authLimiter(r); limiter != nil {
		return limiter
	}
	if r.Method == http.MethodGet && r.URL.Path == "/api/events" {
		return rl.SSEOpen
	}
	if isBotManagementMutation(r) {
		return rl.BotManage
	}
	if isProfileMutation(r) {
		return rl.Profile
	}
	if isGroupCallMutation(r) {
		return rl.GroupCall
	}
	if isCallSignalMutation(r) {
		return rl.CallSignal
	}

	return nil
}

func (rl *RateLimiters) authLimiter(r *http.Request) *ratelimit.RateLimiter {
	if r.Method != http.MethodPost || !strings.HasPrefix(r.URL.Path, "/api/auth/") {
		return nil
	}
	switch r.URL.Path {
	case "/api/auth/send-code":
		return rl.SendCode
	case "/api/auth/verify-code":
		return rl.VerifyCode
	case "/api/auth/complete-registration":
		return rl.Register
	case "/api/auth/sse-auth":
		return rl.SSEAuth
	default:
		return nil
	}
}

// isGroupCallMutation matches the two call writes that hit the SFU admin API
// and fan out SSE: a join and a key publication.
func isGroupCallMutation(r *http.Request) bool {
	isJoin := r.Method == http.MethodPost &&
		strings.HasPrefix(r.URL.Path, "/api/chats/") &&
		strings.HasSuffix(r.URL.Path, "/group-call/join")
	isKey := r.Method == http.MethodPut &&
		strings.HasPrefix(r.URL.Path, "/api/group-calls/") &&
		strings.HasSuffix(r.URL.Path, "/key")

	return isJoin || isKey
}

// isCallSignalMutation matches the 1-1 signaling writes. A start creates a
// call, and an ICE candidate is another SSE write to the peer; both need
// their own budget. The current-call read stays unlimited.
func isCallSignalMutation(r *http.Request) bool {
	if r.Method != http.MethodPost {
		return false
	}

	return r.URL.Path == "/api/calls" ||
		strings.HasPrefix(r.URL.Path, "/api/calls/")
}

// isBotManagementMutation reports the owner-facing bot writes: create,
// rotate the token and delete. Reading the list is cheap and stays unlimited.
func isBotManagementMutation(r *http.Request) bool {
	if !strings.HasPrefix(r.URL.Path, pathBots) {
		return false
	}
	if r.URL.Path != pathBots && !strings.HasPrefix(r.URL.Path, pathBots+"/") {
		// The prefix test alone would also catch lookalikes such as
		// "/api/botsettings", which are not bot routes at all: require the
		// collection itself or a child path.
		return false
	}

	return r.Method == http.MethodPost || r.Method == http.MethodDelete
}

// isProfileMutation reports the caller's own profile writes. The endpoint
// takes only the caller's row, but a rename is fanned out to every co-member.
func isProfileMutation(r *http.Request) bool {
	return r.Method == http.MethodPatch && r.URL.Path == pathProfile
}

// pathProfile is the caller's own profile (GET/PATCH /api/users/me).
const pathProfile = "/api/users/me"

// Handler returns the underlying chi mux for mounting.
func (t *Transport) Handler() http.Handler {
	return t.mux
}

// routeMissHeader marks responses produced by chi's NotFound/MethodNotAllowed
// handlers — the only reliable "no Huma route matched" signal. Response
// status alone is not: migrated operations may legitimately answer 404/405
// (e.g. unknown SSE connection ID).
const routeMissHeader = "X-Huma-Route-Miss"

func routeMiss(status int) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set(routeMissHeader, "1")
		http.Error(w, http.StatusText(status), status)
	}
}

// FallbackHandler serves unmatched requests through the next handler (the
// infra mux with health probes and the well-known endpoint). Requests handled
// by a Huma operation never reach it.
func (t *Transport) FallbackHandler(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		buf := newFallbackBuffer(w)
		t.mux.ServeHTTP(buf, r)

		if buf.miss {
			// No Huma route matched — discard the buffered miss response and
			// let the infra mux serve the request from scratch.
			buf.flushUnsent(next, r)

			return
		}

		// Huma handled it — commit anything not already written (e.g. a
		// status-only response); streamed responses were already passed
		// through while the handler ran.
		buf.flush()
	})
}

// fallbackBuffer sits between Huma and the real ResponseWriter so the
// fallback decision can be made from the route-miss marker instead of the
// response status (a migrated operation may legitimately answer 404/405).
//
// It owns a separate header map so Huma's headers never leak into the
// response on fall-through. The body is NOT buffered: as soon as the response
// begins (first WriteHeader), the marker decides the fate — a route miss
// stays buffered (a tiny 404/405 body), anything else is replayed to the
// underlying writer immediately and every further write/flush passes through.
// This preserves incremental delivery for SSE, file downloads, and any other
// streaming response.
type fallbackBuffer struct {
	http.ResponseWriter
	header      http.Header
	buf         bytes.Buffer
	status      int
	wrote       bool
	miss        bool
	passthrough bool
}

// Unwrap lets http.ResponseController reach the underlying ResponseWriter
// (write deadlines for streamed federated files, flusher, hijacker).
func (f *fallbackBuffer) Unwrap() http.ResponseWriter { return f.ResponseWriter }

func newFallbackBuffer(w http.ResponseWriter) *fallbackBuffer {
	return &fallbackBuffer{ResponseWriter: w, header: make(http.Header)}
}

func (f *fallbackBuffer) Header() http.Header {
	return f.header
}

func (f *fallbackBuffer) WriteHeader(code int) {
	if f.wrote {
		return
	}

	f.wrote = true
	f.status = code
	f.decide()
}

func (f *fallbackBuffer) Write(payload []byte) (int, error) {
	if !f.wrote {
		f.wrote = true
		f.status = http.StatusOK
		f.decide()
	}

	if f.passthrough {
		// Middleware passthrough: fallbackBuffer forwards handler-produced
		// responses (JSON/SSE/file streams) to the real writer and never renders
		// user input itself.
		// codeql[go/reflected-xss]
		return f.ResponseWriter.Write(payload)
	}

	return f.buf.Write(payload)
}

// Flush forwards to the underlying flusher once streaming has begun; it is a
// no-op while still buffering (nothing reached the client yet).
func (f *fallbackBuffer) Flush() {
	if !f.passthrough {
		return
	}

	if ff, ok := f.ResponseWriter.(http.Flusher); ok {
		ff.Flush()
	}
}

// decide runs once, when the response begins. The route-miss marker is set by
// the router's NotFound/MethodNotAllowed handlers before they write, so it is
// reliable at this point.
func (f *fallbackBuffer) decide() {
	if f.header.Get(routeMissHeader) != "" {
		f.miss = true

		return
	}

	f.passthrough = true

	for key, values := range f.header {
		for _, value := range values {
			f.ResponseWriter.Header().Add(key, value)
		}
	}

	if f.status != 0 {
		f.ResponseWriter.WriteHeader(f.status)
	}

	if f.buf.Len() > 0 {
		_, _ = f.ResponseWriter.Write(f.buf.Bytes()) //nolint:errcheck // best-effort: committing buffered prefix
		f.buf.Reset()
	}
}

// flush commits a response that never started writing (e.g. status-only).
func (f *fallbackBuffer) flush() {
	if f.miss || f.passthrough {
		return
	}

	if f.status != 0 {
		f.ResponseWriter.WriteHeader(f.status)
	}

	_, _ = f.ResponseWriter.Write(f.buf.Bytes()) //nolint:errcheck // best-effort: committing buffered response
}

func (f *fallbackBuffer) flushUnsent(next http.Handler, r *http.Request) {
	// Nothing was written to the underlying writer; the next handler starts
	// with a clean slate (its own headers and status).
	next.ServeHTTP(f.ResponseWriter, r)
}

func (t *Transport) registerSSE(api huma.API, hub *sse.Hub, st *store.Store, svc *service.Service, cfg *config.Config) {
	huma.Register(api, huma.Operation{
		OperationID: "sse",
		Method:      http.MethodGet,
		Path:        "/api/events",
		Summary:     "Server-sent events stream",
		Description: "Streams real-time events (messages, chat changes, typing) to the client via SSE.",
	}, func(ctx context.Context, input *sseInput) (*huma.StreamResponse, error) {
		return &huma.StreamResponse{
			Body: func(hctx huma.Context) {
				runSSE(ctx, hctx, hub, st, svc, cfg, input.ConnectionID)
			},
		}, nil
	})
}

// corsMaxAgeSeconds caps how long a browser may cache a CORS preflight: ten
// minutes, so ordinary calls stop paying an OPTIONS round-trip each.
const corsMaxAgeSeconds = "600"

// corsExposedHeaders lists the response headers a cross-origin browser
// client may read. Retry-After must be visible: api/client.ts backs off
// from res.headers.get("Retry-After"), and without this header a 429 body
// is the only signal the UI gets.
const corsExposedHeaders = "Retry-After"

// SetCORSHeaders writes the single shared CORS header set through set,
// which abstracts the two header sinks of this codebase: net/http (the
// server corsMiddleware) and huma.Context (the SSE stream below). The
// origin guard ("*" for tests/dev, an exact valid origin in production,
// nothing for a missing or malformed one) matches corsMiddleware; the
// preflight-only Max-Age keeps ordinary responses, including the stream
// itself, free of a meaningless cache directive.
func SetCORSHeaders(set func(key, value string), origin string, preflight bool) {
	if origin == "*" || config.IsValidCORSOrigin(origin) {
		set("Access-Control-Allow-Origin", origin)
	}

	set("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
	set("Access-Control-Allow-Headers", "Content-Type, Authorization")
	set("Access-Control-Expose-Headers", corsExposedHeaders)

	if preflight {
		set("Access-Control-Max-Age", corsMaxAgeSeconds)
	}
}

type sseInput struct {
	ConnectionID string `doc:"Unique connection identifier" query:"connectionId"`
}

// sseAuthDeadline bounds how long an unauthenticated SSE stream may stay
// open. The client opens the stream first and authenticates it with a
// separate sse-auth request; without a deadline an anonymous client could
// hold streams (each with a 128-event buffer) forever.
const sseAuthDeadline = 30 * time.Second

// maxSSEConnections caps concurrent SSE streams process-wide. Per-user/IP
// accounting lives in the hub; this is only a backstop so one anonymous
// client cannot hold thousands of streams.
const maxSSEConnections = 1024

// sseActive counts live SSE streams for the maxSSEConnections backstop.
var sseActive atomic.Int64

// validConnectionID reports whether a client-chosen connection ID is safe to
// register: 1-128 chars of [A-Za-z0-9._-]. UUIDs (what the frontend sends)
// pass; separators and control characters do not.
func validConnectionID(id string) bool {
	if id == "" || len(id) > 128 {
		return false
	}

	for i := range len(id) {
		if !isConnectionIDChar(id[i]) {
			return false
		}
	}

	return true
}

// isConnectionIDChar reports whether c may appear in a client-chosen SSE
// connection ID.
func isConnectionIDChar(c byte) bool {
	switch {
	case c >= 'a' && c <= 'z',
		c >= 'A' && c <= 'Z',
		c >= '0' && c <= '9',
		c == '.' || c == '_' || c == '-':
		return true
	default:
		return false
	}
}

// rejectSSE answers an SSE open request with a JSON error before the stream
// starts, matching the pre-migration validation shape.
func rejectSSE(hctx huma.Context, status int, message string) {
	hctx.SetHeader("Content-Type", "application/json")
	hctx.SetStatus(status)
	_, _ = fmt.Fprintf(hctx.BodyWriter(), `{"error":%q}`, message) //nolint:errcheck // best-effort: validation error before stream starts
}

// runSSE mirrors the existing handler.SSE behavior: register a connection,
// write the connected event, then loop between heartbeats and hub events.
//
// The stream registers before authentication by design (the client
// authenticates with sse-auth once the headers arrive), so an
// unauthenticated stream is closed sseAuthDeadline after opening and the
// total number of streams is capped by maxSSEConnections.
func runSSE(ctx context.Context, hctx huma.Context, hub *sse.Hub, st *store.Store, svc *service.Service, cfg *config.Config, connectionID string) {
	if connectionID == "" {
		rejectSSE(hctx, http.StatusBadRequest, "connectionId required")

		return
	}

	if len(connectionID) > 128 {
		rejectSSE(hctx, http.StatusBadRequest, "connectionId too long")

		return
	}

	if !validConnectionID(connectionID) {
		rejectSSE(hctx, http.StatusBadRequest, "invalid connectionId")

		return
	}

	if hub == nil {
		rejectSSE(hctx, http.StatusInternalServerError, "internal error")

		return
	}

	if sseActive.Add(1) > maxSSEConnections {
		sseActive.Add(-1)
		rejectSSE(hctx, http.StatusTooManyRequests, "too many connections")

		return
	}

	defer sseActive.Add(-1)

	// A live connection ID belongs to the stream that opened it: replacing an
	// authenticated stream would close a victim, and replacing an
	// unauthenticated one let anyone who knew the ID hijack its auth window.
	// Clients generate a fresh UUID per connection.
	if hub.GetConnection(connectionID) != nil {
		rejectSSE(hctx, http.StatusConflict, "connection id in use")

		return
	}

	writer := hctx.BodyWriter()
	flusher, ok := writer.(http.Flusher)
	if !ok {
		hctx.SetHeader("Content-Type", "application/json")
		hctx.SetStatus(http.StatusInternalServerError)
		_, _ = fmt.Fprint(hctx.BodyWriter(), `{"error":"streaming unsupported"}`) //nolint:errcheck // best-effort: streaming unsupported
		return
	}

	// Register the connection BEFORE the response headers are sent. The
	// client authenticates the stream with a separate request as soon as the
	// headers arrive, and that request 404s when the connection is not
	// registered yet: a stream that stayed open but unauthorized would
	// silently deliver no events.
	conn := hub.Register(connectionID)
	defer func() { //nolint:contextcheck // request context is cancelled by now, need fresh context.Background()
		hub.Unregister(connectionID, conn)
		conn.Lock()
		uid := conn.UserID
		sid := conn.SessionID
		conn.Unlock()

		if uid != "" && st != nil && svc != nil && st.RemoveConnectionForSession(uid, sid) {
			svc.BroadcastUserStatus(context.Background(), uid, false)
		}
	}()

	hctx.SetHeader("Content-Type", "text/event-stream")
	hctx.SetHeader("Cache-Control", "no-cache")
	hctx.SetHeader("Connection", "keep-alive")
	// nginx buffers proxied responses by default; SSE needs immediate flushes.
	hctx.SetHeader("X-Accel-Buffering", "no")
	// The stream answers from inside the Huma stack, so it shares the
	// single CORS header set with corsMiddleware instead of duplicating
	// the origin guard here.
	if cfg != nil {
		SetCORSHeaders(hctx.SetHeader, cfg.CORS.Origin, false)
	}
	hctx.SetStatus(http.StatusOK)

	writeEvent(writer, flusher, "connected", map[string]string{"status": "ok"})

	heartbeat := time.NewTicker(sse.HeartbeatInterval)
	defer heartbeat.Stop()

	// An unauthenticated stream never becomes useful: close it even when the
	// client just holds the connection open.
	authDeadline := time.NewTimer(sseAuthDeadline)
	defer authDeadline.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-authDeadline.C:
			conn.Lock()
			authorized := conn.Authorized
			conn.Unlock()

			if !authorized {
				return
			}
		case <-heartbeat.C:
			expired, warn, expiresAt := checkSSEHeartbeat(ctx, conn, st, cfg)

			if expired {
				writeEvent(writer, flusher, "token_expired", map[string]any{
					"message": "token expired",
				})

				return
			}

			if warn {
				writeEvent(writer, flusher, "token_expiring", map[string]any{
					"expiresAt": expiresAt.Format(time.RFC3339),
				})
			}

			// A real event, not an SSE comment: comments are invisible to
			// EventSource, so the browser cannot use them as a liveness
			// signal for a half-open stream.
			writeEvent(writer, flusher, "ping", map[string]any{})

		case evt, ok := <-conn.Channel:
			if !pumpSSEEvent(conn, writer, flusher, evt, ok) {
				return
			}
		}
	}
}

// pumpSSEEvent delivers one hub event to an authorized stream. It reports
// whether the loop continues: a closed channel ends the stream, an event for
// an unauthorized connection is skipped.
func pumpSSEEvent(conn *sse.Connection, w io.Writer, flusher http.Flusher, evt sse.Event, ok bool) bool {
	if !ok {
		return false
	}

	conn.Lock()
	authorized := conn.Authorized
	conn.Unlock()

	if !authorized {
		return true
	}

	writeEvent(w, flusher, evt.Event, evt.Data)

	return true
}

// checkSSEHeartbeat processes one heartbeat tick for a stream: token-expiry
// bookkeeping plus revalidation of the session token against the store.
// Logout revokes the token in the store without touching the hub, so a
// stream whose token stopped working is expired here instead of receiving
// events until ExpiresAt.
func checkSSEHeartbeat(ctx context.Context, conn *sse.Connection, st *store.Store, cfg *config.Config) (bool, bool, time.Time) {
	var expired, warn bool

	conn.Lock()
	if conn.Authorized {
		remaining := time.Until(conn.ExpiresAt)
		if remaining <= 0 {
			conn.Authorized = false
			expired = true
		} else if cfg != nil && remaining <= cfg.Auth.TokenExpiryWarning && !conn.Warned {
			conn.Warned = true
			warn = true
		}
	}

	authorized := conn.Authorized
	sessionID := conn.SessionID
	expiresAt := conn.ExpiresAt
	conn.Unlock()

	if authorized && !expired && st != nil {
		if sessionID != "" {
			// The session is the source of truth: logout and per-device
			// revocation invalidate the stream even when its recorded expiry
			// is still in the future.
			session, err := st.GetSessionByIDE(ctx, sessionID)
			if err != nil {
				// A transient storage error is not a revoked session: keep the
				// stream alive and re-check on the next heartbeat instead of
				// disconnecting every client during a database hiccup.
				slog.Warn("session check failed on SSE heartbeat", "sessionID", sessionID, "err", err)
			} else if session == nil || !session.Active(time.Now().UTC()) {
				conn.Lock()
				conn.Authorized = false
				conn.Unlock()
				expired = true
			} else {
				// A long-lived stream is activity too: keep last_seen_at
				// fresh (the store throttles the write).
				touchSession(ctx, st, sessionID)
			}
		}
	}

	return expired, warn, expiresAt
}

func writeEvent(w io.Writer, flusher http.Flusher, event string, data any) {
	jsonData, err := json.Marshal(data)
	if err != nil {
		return
	}

	fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, jsonData) //nolint:errcheck // best-effort: SSE writer
	flusher.Flush()
}

// --- Transport middleware ---

// federationScheme names the security scheme used by server-to-server
// federation endpoints.
const federationScheme = "federationSignature"

// federationTimestampToleranceSec bounds federation signature timestamps,
// matching the pre-migration transport.
const federationTimestampToleranceSec = 300

// maxFederatedBody caps the request body read while verifying an inbound
// federation signature, which happens before the signature is known to be
// valid and before any credential is presented.
const maxFederatedBody = 1 << 20

// requestContextKey stores the raw *http.Request/*http.ResponseWriter for
// operations that need direct request access (multipart uploads).
type (
	requestContextKey struct{}
	responseWriterKey struct{}
)

// requestFromContext retrieves the raw *http.Request stored by
// requestStashMiddleware.
func requestFromContext(ctx context.Context) (*http.Request, bool) {
	r, ok := ctx.Value(requestContextKey{}).(*http.Request)
	return r, ok && r != nil
}

// responseWriterFromContext retrieves the raw http.ResponseWriter stored by
// requestStashMiddleware.
func responseWriterFromContext(ctx context.Context) (http.ResponseWriter, bool) {
	w, ok := ctx.Value(responseWriterKey{}).(http.ResponseWriter)
	return w, ok && w != nil
}

// requestStashMiddleware stores the raw request and writer in the context so
// operations that need them (multipart upload) can retrieve them. It also
// attaches the request metadata the moderation audit log records.
func requestStashMiddleware(extractor *ratelimit.ClientIPExtractor) func(huma.Context, func(huma.Context)) {
	return func(ctx huma.Context, next func(huma.Context)) {
		r, w := humachi.Unwrap(ctx)
		ctx = huma.WithValue(huma.WithValue(ctx, requestContextKey{}, r), responseWriterKey{}, w)
		ctx = huma.WithContext(ctx, service.WithAuditRequest(ctx.Context(), auditRequest(extractor, r)))
		next(ctx)
	}
}

// auditRequest derives the client address and user agent for the audit log.
// The address goes through the shared extractor, so a trusted proxy's
// X-Forwarded-For is honored and a spoofed one is not; without an extractor
// the raw peer address is recorded.
func auditRequest(extractor *ratelimit.ClientIPExtractor, r *http.Request) service.AuditRequest {
	ip := r.RemoteAddr
	if extractor != nil {
		ip = extractor.ClientIP(r)
	} else if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		ip = host
	}

	return service.AuditRequest{IP: ip, UserAgent: r.UserAgent()}
}

// FederatedAuthMiddleware verifies federation signature headers on operations
// that declare the federation security scheme. On success the verified source
// server is stashed in the request context (mirroring the pre-migration middleware
// contract where handlers read X-Federation-Server directly).
func FederatedAuthMiddleware(fm *federation.Manager) func(ctx huma.Context, next func(huma.Context)) {
	return func(ctx huma.Context, next func(huma.Context)) {
		needsFed := false
		for _, scheme := range ctx.Operation().Security {
			if _, ok := scheme[federationScheme]; ok {
				needsFed = true
				break
			}
		}

		if !needsFed {
			next(ctx)

			return
		}

		r, w := humachi.Unwrap(ctx)

		switch verified, tooLarge := verifyFederatedRequest(fm, w, r); {
		case tooLarge:
			ctx.SetHeader("Content-Type", "application/json")
			ctx.SetStatus(http.StatusRequestEntityTooLarge)
			_, _ = fmt.Fprintf(ctx.BodyWriter(), `{"error":"request body too large"}`) //nolint:errcheck // best-effort: rejection

			return
		case !verified:
			ctx.SetHeader("Content-Type", "application/json")
			ctx.SetStatus(http.StatusUnauthorized)
			_, _ = fmt.Fprintf(ctx.BodyWriter(), `{"error":"unauthorized"}`) //nolint:errcheck // best-effort: auth rejection

			return
		}

		next(huma.WithValue(ctx, federatedServerKey{}, feddomain.Normalize(r.Header.Get("X-Federation-Server"))))
	}
}

// verifyFederatedRequest checks federation headers, timestamp tolerance, and
// the request signature, capping the signature body at 1 MiB. It mirrors
// handler.VerifyFederatedRequest minus the response writing (the transport
// owns the wire response). tooLarge reports a body over the cap so the caller
// can answer 413 like the pre-migration transport.
func verifyFederatedRequest(fm *federation.Manager, w http.ResponseWriter, r *http.Request) (bool, bool) {
	// Without a federation manager (federation disabled) no inbound
	// server-to-server request can verify: fail closed instead of panicking
	// on a nil manager.
	if fm == nil {
		return false, false
	}
	serverDomain := feddomain.Normalize(r.Header.Get("X-Federation-Server"))
	signature := r.Header.Get("X-Federation-Signature")
	timestampStr := r.Header.Get("X-Federation-Timestamp")
	nonce := r.Header.Get(federation.NonceHeader)

	if serverDomain == "" || signature == "" || timestampStr == "" || nonce == "" {
		return false, false
	}

	// A missing header means the pre-versioning protocol (v1), which this
	// server no longer speaks. Refuse it explicitly rather than accepting a
	// payload it cannot read.
	version := r.Header.Get(federation.ProtocolHeader)
	if version == "" {
		version = "1"
	}
	parsed, err := strconv.Atoi(version)
	if err != nil || parsed != federation.CurrentProtocolVersion {
		return false, false
	}

	timestamp, err := strconv.ParseInt(timestampStr, 10, 64)
	if err != nil {
		return false, false
	}

	now := time.Now().Unix()
	if now-timestamp > federationTimestampToleranceSec || timestamp-now > federationTimestampToleranceSec {
		return false, false
	}

	// This read happens before the signature is checked, so the cap is what
	// bounds memory for an anonymous request naming any host. A federated
	// message carries at most MaxMessageLen of text plus MaxEncryptedPayloadLen
	// of ciphertext, so 1 MiB — the same cap Huma applies to these routes
	// afterwards — leaves an order of magnitude of headroom.
	r.Body = http.MaxBytesReader(w, r.Body, maxFederatedBody)
	bodyBytes, err := io.ReadAll(r.Body)
	if err != nil {
		var maxErr *http.MaxBytesError
		return false, errors.As(err, &maxErr)
	}

	r.Body = io.NopCloser(bytes.NewReader(bodyBytes))

	if !fm.Verify(r.Context(), serverDomain, signature, r.Method, r.URL.RequestURI(), bodyBytes, timestamp, nonce) {
		return false, false
	}
	r.Header.Set("X-Federation-Server", serverDomain)

	return true, false
}

// federatedServerKey stores the verified remote server domain.
type federatedServerKey struct{}

// federatedServerFromContext returns the verified remote server domain.
func federatedServerFromContext(ctx context.Context) string {
	if domain, ok := ctx.Value(federatedServerKey{}).(string); ok {
		return domain
	}

	return ""
}

// The fedPost/fedPatch/fedDelete helpers fan out fire-and-forget federation
// requests. A nil client (federation disabled, e.g. in tests) is a no-op
// instead of a panic; an empty server is skipped like the client itself does.
func fedPost(ctx context.Context, c *federation.Client, server, path string, body any) {
	if c == nil || server == "" {
		return
	}

	c.Post(ctx, server, path, body)
}

func fedPatch(ctx context.Context, c *federation.Client, server, path string, body any) {
	if c == nil || server == "" {
		return
	}

	c.Patch(ctx, server, path, body)
}

func fedDelete(ctx context.Context, c *federation.Client, server, path string) {
	if c == nil || server == "" {
		return
	}

	c.Delete(ctx, server, path)
}

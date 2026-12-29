// Package service holds the framework-independent business logic of the
// application. Handlers (the HTTP transport layer) delegate to service
// methods, which operate only on the store, the realtime hub, configuration
// and external senders — never on http.Request/ResponseWriter.
package service

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"fast_chat/calls"
	"fast_chat/config"
	"fast_chat/email"
	"fast_chat/model"
	"fast_chat/push"
	"fast_chat/sse"
	"fast_chat/store"
	"fast_chat/store/repository"
)

// log returns the process default logger at call time, so a logger configured
// later via slog.SetDefault (e.g. request-context tracing in main) is picked
// up instead of being captured once at package init.
func log() *slog.Logger {
	return slog.Default()
}

// pushSender abstracts the web-push delivery service so the service can be
// tested without network access.
type pushSender interface {
	SendToUser(ctx context.Context, payload []byte, subscriptions []model.PushSubscription)
}

// Service aggregates every external dependency required by the business
// logic so a handler (or any future transport, e.g. Huma operations) only
// has to hold a single reference. Fields are unexported: they are wired once
// by New and cannot be swapped afterwards.
type Service struct {
	repos repository.Repositories
	// hub is the realtime hub. It stays concrete: the typing state and the
	// federation tests work with the connections themselves.
	hub *sse.Hub
	// events is the fan-out of the service. It is an interface, so the rules
	// can be tested without a hub: the real one satisfies it unchanged.
	events eventSender
	cfg    *config.Config
	email  email.Sender
	push   pushSender
	// fed is the signed server-to-server client. It is optional: without it
	// the federation catch-up does not run, and only the local server talks
	// to its peers.
	fed federationSender
	// calls is the registry of the ongoing calls. It is optional: without it
	// the call domain is disabled.
	calls *calls.Manager
	// livekit controls the group-call rooms (participant list, removal). It is
	// optional: without it group calls are disabled.
	livekit liveKitAdmin
	// authMu serializes the per-account login + trim step. Without it two
	// concurrent logins can both pass the session cap before either trims,
	// or race the same-device SELECT→INSERT.
	authMu       sync.Mutex
	botPruneMu   sync.Mutex
	lastBotPrune time.Time
	// fileMu serializes the upload dedup insert against the orphan sweep.
	// Dedup points a new row at a path found by hash while the GC decides to
	// delete bytes from the rows; interleaved, the GC can remove the blob
	// between the lookup and the insert and leave a record that answers 404
	// forever and blocks re-uploading the same content.
	fileMu sync.Mutex
	// botLastSeen tracks the Bot API activity of external bots. Bots have no
	// SSE connection, so their presence is driven by polling requests and a
	// five-minute expiry sweep.
	botPresenceMu sync.Mutex
	botLastSeen   map[string]time.Time
	// fedPolicy caches the federation policy briefly: every inbound federated
	// request asks for it, and a SQLite round-trip per request is avoidable.
	fedPolicyMu sync.RWMutex
	fedPolicy   *model.FederationPolicy
	fedPolicyAt time.Time
	// messageSettings caches the effective edit/delete windows for the same
	// reason; admin writes invalidate it immediately.
	messageSettingsMu sync.RWMutex
	messageSettings   *messageTTLValues
	messageSettingsAt time.Time
	// channelSearchMu guards the federated channel-search cache and per-user
	// search budget (each search fans out to up to 16 peers).
	channelSearchMu    sync.Mutex
	channelSearchCache map[string]channelSearchCacheEntry
	channelSearchRate  map[string][]time.Time
	// fedCallRate is the per-(peer, callee) inbound federated call budget.
	fedCallRateMu sync.Mutex
	fedCallRate   map[string][]time.Time
	// botUpdateWake wakes long-polling bots immediately when an update is
	// appended, replacing the 100 ms SELECT loop.
	botUpdateMu   sync.Mutex
	botUpdateWake map[string]chan struct{}
	// fedUserSearchRate bounds remote peer user-catalog enumeration.
	fedUserSearchMu   sync.Mutex
	fedUserSearchRate map[string][]time.Time
	// botCallbackRate limits inline-button presses per user (each press
	// persists a callback row and a bot update).
	botCallbackMu   sync.Mutex
	botCallbackRate map[string][]time.Time
	// groupCallReservations holds short-lived join reservations so concurrent
	// joins cannot all pass the participant cap before clients connect.
	groupCallReserveMu sync.Mutex
	groupCallReserved  map[string]map[string]time.Time
	// masterBotOnce makes the legacy identity migration a startup concern
	// instead of an immediate write transaction on every root bot message.
	masterBotOnce sync.Once
	masterBotErr  error
}

// New builds a Service bound to the given store, hub and config. The email
// sender is derived from the config each time so constructor callers never
// have to reason about SMTP vs debug mode.
func New(s *store.Store, cfg *config.Config, hub *sse.Hub, ps *push.Service) *Service {
	repos := s.Repositories()
	return NewWithRepositories(&repos, cfg, hub, ps)
}

// NewWithRepositories wires the service from domain contracts, so a future
// PostgreSQL storage implementation can be injected without touching the
// business logic.
func NewWithRepositories(repos *repository.Repositories, cfg *config.Config, hub *sse.Hub, ps *push.Service) *Service {
	svc := &Service{
		repos:       *repos,
		hub:         hub,
		cfg:         cfg,
		email:       newEmailSender(cfg),
		botLastSeen: make(map[string]time.Time),
	}
	// Guard against a nil *sse.Hub being wrapped in a non-nil eventSender
	// interface, which would defeat the `s.events == nil` check in sendEvent
	// and panic on Hub.Send.
	if hub != nil {
		svc.events = hub
	}
	// Guard against a nil *push.Service being wrapped in a non-nil pushSender
	// interface, which would defeat the `s.push == nil` check in SendPushForMessage.
	if ps != nil {
		svc.push = ps
	}

	return svc
}

// ServerDomain returns the local federation domain.
func (s *Service) ServerDomain() string {
	if s.cfg == nil {
		return ""
	}
	return s.cfg.Server.Domain
}

// eventSender is the part of the SSE hub the service uses.
type eventSender interface {
	Send(userID string, event sse.Event)
}

// sendEvent delivers an event to the connections of a user. A service without
// a fan-out (some of the tests build one by hand) drops the events.
func (s *Service) sendEvent(userID string, event sse.Event) {
	if s.events == nil {
		return
	}

	s.events.Send(userID, event)
}

//nolint:ireturn // the two concrete senders are interchangeable; callers hold email.Sender
func newEmailSender(cfg *config.Config) email.Sender {
	if cfg.Email.DebugMode {
		return email.NewDebugSender()
	}

	if cfg.Email.SMTP.Host != "" {
		return email.NewSMTPSender(
			cfg.Email.SMTP.Host,
			cfg.Email.SMTP.Port,
			cfg.Email.SMTP.Username,
			cfg.Email.SMTP.Password,
			cfg.Email.SMTP.From,
		)
	}

	if cfg != nil && !cfg.Email.DebugMode {
		log().Warn("SMTP is not configured and debug email mode is off: verification codes will not reach users")
	}
	return email.NewDebugSender()
}

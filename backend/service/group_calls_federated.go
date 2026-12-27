package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"fast_chat/calls"
	"fast_chat/federation"
	"fast_chat/internal/ids"
	"fast_chat/model"
	"fast_chat/sse"
	"fast_chat/store"
)

// applyFederatedChatGroupCall reconciles a replica with the owner's state from
// a catch-up DTO. A chat owned by another peer is skipped: only the owner is
// authoritative for its call. The bool reports whether the delta row was
// applied; false keeps the catch-up cursor before this page for a retry.
//
// This wrapper keeps the old call sites test-compatible. The catch-up path
// passes the page's ServerNow via applyFederatedChatGroupCallAt.
func (s *Service) applyFederatedChatGroupCall(ctx context.Context, peer string, chat *model.Chat, view *GroupCallView) bool {
	return s.applyFederatedChatGroupCallAt(ctx, peer, chat, view, time.Time{})
}

// applyFederatedChatGroupCallAt is applyFederatedChatGroupCall with the
// snapshot instant of the owner page. A nil view is stale only when it was
// produced after the replica's call started: a call started after the snapshot
// is live and must not be ended by a page that predates it.
func (s *Service) applyFederatedChatGroupCallAt(ctx context.Context, peer string, chat *model.Chat, view *GroupCallView, snapshotAt time.Time) bool {
	if chat.RemoteServer != peer {
		return true
	}
	if chat.Type != chatTypeGroup {
		return true
	}

	if view == nil || view.Status != model.GroupCallStatusActive {
		active, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chat.ID)
		if !ok {
			return true
		}
		if !snapshotAt.IsZero() && active.StartedAt.After(snapshotAt) {
			return true
		}
		ended, changed, err := s.repos.GroupCalls.EndActiveGroupCall(ctx, active.ID, "replica_stale", time.Now().UTC())
		if err != nil {
			log().Warn("federated replica call could not be ended",
				"chatID", chat.ID, "callID", active.ID, "err", err)
			return true
		}
		if changed {
			s.broadcastGroupCall(ctx, chat.ID, eventGroupCallEnded, groupCallView(ended))
		}
		return true
	}

	existing, hasActive := s.repos.GroupCalls.GetActiveGroupCall(ctx, chat.ID)
	if !validFederatedGroupCallView(chat, view, existing) {
		log().Warn("federated group call replica rejected",
			"chatID", chat.ID, "callID", view.ID, "startedBy", view.StartedBy)
		return true
	}

	if hasActive && replicaSnapshotUnchanged(existing, view) {
		return true
	}

	call := &model.GroupCall{
		ID: view.ID, ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: view.StartedBy, StartedAt: view.StartedAt,
		EndedAt: view.EndedAt, Status: view.Status,
		PeakParticipants: view.PeakParticipants, EndReason: view.EndReason,
		OwnerServer: peer, ParticipantIDs: view.ParticipantIDs, RekeyBy: view.RekeyBy,
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, call); err != nil {
		if errors.Is(err, store.ErrGroupCallStale) {
			return true
		}
		if isPermanentReplicaStoreError(err) {
			// A row that can never be stored must not pin the peer's whole
			// delta: skipping it lets the cursor advance past the bad row.
			log().Warn("federated group call replica rejected",
				"chatID", chat.ID, "callID", call.ID, "err", err)
			return true
		}
		log().Warn("federated group call replica could not be stored", "chatID", chat.ID, "err", err)
		return false
	}

	// The owner replaced the call: members have to see the old call end
	// before the new one starts.
	if hasActive && existing.ID != view.ID {
		if old, ok := s.repos.GroupCalls.GetGroupCall(ctx, existing.ID); ok {
			s.broadcastGroupCall(ctx, chat.ID, eventGroupCallEnded, groupCallView(old))
		} else {
			log().Warn("ended federated replica call could not be loaded",
				"chatID", chat.ID, "callID", existing.ID)
		}
	}
	s.broadcastGroupCall(ctx, chat.ID, eventGroupCallUpdated, groupCallView(call))
	return true
}

// validFederatedGroupCallView rejects a wire snapshot the owner could not have
// produced for this chat. The id and starter are invariants the local row and
// the SSE consumers rely on. Protocol v3 always sends the chat id; an omitted
// one is accepted only as malformed-producer robustness, because the local id
// is authoritative.
//
// A starter that left the chat is accepted only for the same live call: being
// removed from the membership must not freeze the replica's snapshot.
func validFederatedGroupCallView(chat *model.Chat, view *GroupCallView, existing *model.GroupCall) bool {
	if view.ID == "" || view.StartedAt.IsZero() || view.StartedBy == "" {
		return false
	}
	if !IsMember(chat, view.StartedBy) &&
		(existing == nil || existing.ID != view.ID || existing.StartedBy != view.StartedBy) {

		return false
	}
	return view.ChatID == "" || view.ChatID == chat.ID
}

func replicaSnapshotUnchanged(existing *model.GroupCall, view *GroupCallView) bool {
	return existing.ID == view.ID &&
		existing.PeakParticipants == view.PeakParticipants &&
		existing.RekeyBy == view.RekeyBy &&
		sameParticipantSnapshot(existing.ParticipantIDs, view.ParticipantIDs)
}

// isPermanentReplicaStoreError reports replica rows that can never be stored.
// ErrGroupCallInvalidReplica is unreachable through catch-up because
// validFederatedGroupCallView rejects such snapshots first; the branch stays as
// a defensive guard for other callers of the store method.
func isPermanentReplicaStoreError(err error) bool {
	return errors.Is(err, store.ErrGroupCallIDConflict) ||
		errors.Is(err, store.ErrGroupCallInvalidReplica)
}

// sameParticipantSnapshot compares participant multisets: the SFU does not
// promise a stable order, but duplicates are significant.
func sameParticipantSnapshot(first, second []string) bool {
	if slices.Equal(first, second) {
		return true
	}

	sortedFirst := slices.Clone(first)
	sortedSecond := slices.Clone(second)
	slices.Sort(sortedFirst)
	slices.Sort(sortedSecond)

	return slices.Equal(sortedFirst, sortedSecond)
}

// JoinFederatedGroupCall lets a peer's server join a locally owned group. The
// owner is the only server that may mint a token for its room, so the peer
// forwards its member here. A peer may only act for its own users.
func (s *Service) JoinFederatedGroupCall(ctx context.Context, peer, userID, chatID, displayName string) (GroupCallJoin, error) {
	chat, err := s.Chat(ctx, chatID)
	if err != nil {
		return GroupCallJoin{}, err
	}
	if chat.Type != chatTypeGroup || chat.RemoteServer != "" {
		return GroupCallJoin{}, ErrGroupCallNotGroup
	}
	if !UserIDBelongsToServer(userID, peer) {
		return GroupCallJoin{}, ErrNotParticipant
	}

	name, err := normalizeDisplayName(displayName)
	if err != nil {
		name = userID
	}

	return s.joinGroupCall(ctx, chat, userID, name, "")
}

// joinFederatedGroupCall proxies a join to the chat owner. The token and the
// call view come back from the owner; the view is cached as a replica so the
// card and the busy check work without another round trip.
func (s *Service) joinFederatedGroupCall(ctx context.Context, userID string, chat *model.Chat) (GroupCallJoin, error) {
	body := map[string]any{
		keyUserID:     userID,
		"displayName": s.nickOf(ctx, userID),
	}
	path := federation.Path("groups", chat.ID, "call", "join")

	data, _, err := s.doSignedGroupCall(ctx, chat.RemoteServer, http.MethodPost, path, body)
	if err != nil {
		return GroupCallJoin{}, mapFederatedGroupCallError(err, false)
	}

	var join GroupCallJoin
	if err := json.Unmarshal(data, &join); err != nil {
		return GroupCallJoin{}, ErrGroupCallUnavailable
	}
	normalized, ok := s.normalizeFederatedGroupCallView(chat, &join.Call)
	if !ok {
		log().Warn("federated group call join view rejected",
			"chatID", chat.ID, "callID", join.Call.ID, "startedBy", join.Call.StartedBy)

		return GroupCallJoin{}, ErrGroupCallUnavailable
	}
	join.Call = normalized

	if !s.cacheFederatedGroupCall(ctx, chat, &join.Call) {
		log().Warn("federated group call join could not cache the replica",
			"chatID", chat.ID, "callID", join.Call.ID)

		return GroupCallJoin{}, ErrGroupCallUnavailable
	}

	return join, nil
}

// normalizeFederatedGroupCallView validates an owner view before it becomes a
// replica. The local chat id and room are authoritative: a wire value from
// another chat must not steer this server's card or its SFU room name.
//
// The owner is authoritative for membership too. The local roster may be
// stale (a member joined or left while this server was offline), so a starter
// missing from it must not reject an otherwise valid owner view.
func (s *Service) normalizeFederatedGroupCallView(chat *model.Chat, view *GroupCallView) (GroupCallView, bool) {
	if view == nil || view.Status != model.GroupCallStatusActive {
		return GroupCallView{}, false
	}
	if view.ID == "" || view.StartedAt.IsZero() || view.StartedBy == "" {
		return GroupCallView{}, false
	}
	if view.ChatID != "" && view.ChatID != chat.ID {
		return GroupCallView{}, false
	}

	normalized := *view
	normalized.ChatID = chat.ID
	normalized.Room = liveKitRoom(chat.ID)

	return normalized, true
}

// cacheFederatedGroupCall stores the owner's view as a replica. It reports
// whether the row was written, so a lazy read can announce a call it just
// learned about without repeating the event for an already known replica.
func (s *Service) cacheFederatedGroupCall(ctx context.Context, chat *model.Chat, view *GroupCallView) bool {
	room := view.Room
	if room == "" {
		room = liveKitRoom(chat.ID)
	}

	call := &model.GroupCall{
		ID: view.ID, ChatID: chat.ID, Room: room,
		StartedBy: view.StartedBy, StartedAt: view.StartedAt,
		EndedAt: view.EndedAt, Status: view.Status,
		PeakParticipants: view.PeakParticipants, EndReason: view.EndReason,
		OwnerServer: chat.RemoteServer, ParticipantIDs: view.ParticipantIDs,
		RekeyBy: view.RekeyBy,
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, call); err != nil {
		if !errors.Is(err, store.ErrGroupCallStale) {
			log().Warn("federated group call replica could not be cached", "chatID", chat.ID, "err", err)
		}

		return false
	}

	return true
}

// federatedGroupCallForChat reads the active call of a remote chat lazily. A
// replica may not have caught up yet, and the card must render on first open.
//
// Known gap: there is no negative cache for "the owner has no active call"
// yet. Rely on the 30-second federated catch-up and revisit if polling becomes
// a problem.
func (s *Service) federatedGroupCallForChat(ctx context.Context, userID string, chat *model.Chat) (GroupCallView, bool, error) {
	path := federation.Path("groups", chat.ID, "call") + "?userId=" + url.QueryEscape(userID)

	data, _, err := s.doSignedGroupCall(ctx, chat.RemoteServer, http.MethodGet, path, nil)
	if err != nil {
		return GroupCallView{}, false, mapFederatedGroupCallError(err, false)
	}

	var body struct {
		Call *GroupCallView `json:"call"`
	}
	if err := json.Unmarshal(data, &body); err != nil {
		return GroupCallView{}, false, ErrGroupCallUnavailable
	}
	if body.Call == nil || body.Call.Status != model.GroupCallStatusActive {
		return GroupCallView{}, false, nil
	}

	normalized, ok := s.normalizeFederatedGroupCallView(chat, body.Call)
	if !ok {
		log().Warn("federated group call read view rejected",
			"chatID", chat.ID, "callID", body.Call.ID, "startedBy", body.Call.StartedBy)

		return GroupCallView{}, false, ErrGroupCallUnavailable
	}

	_, hadActive := s.repos.GroupCalls.GetActiveGroupCall(ctx, chat.ID)
	if s.cacheFederatedGroupCall(ctx, chat, &normalized) && !hadActive {
		s.broadcastGroupCall(ctx, chat.ID, eventGroupCallUpdated, normalized)
	}

	return normalized, true, nil
}

// mapFederatedGroupCallError translates the owner's HTTP error into the
// sentinel the local client already understands. An unrecognised answer is
// reported as "group calls are unavailable" rather than leaking federation
// internals to the caller. Only key operations may treat an uncoded 404 as a
// missing key version: join and lazy read must not reinterpret a missing chat
// that way.
//
// A local ErrGroupCallNotFederated passes through untouched: it is produced
// by doSignedGroupCall when no federation client is configured, not by the
// owner, so there is nothing to translate.
func mapFederatedGroupCallError(err error, keyOperation bool) error {
	if errors.Is(err, ErrGroupCallNotFederated) {
		return ErrGroupCallNotFederated
	}
	statusErr, ok := errors.AsType[*federation.StatusError](err)
	if ok {
		var body struct {
			Code string `json:"code"`
		}
		if json.Unmarshal([]byte(statusErr.Body), &body) == nil {
			switch body.Code {
			case "group-call-full":
				return ErrGroupCallFull
			case "group-call-ended":
				return ErrGroupCallEnded
			case "group-call-not-group":
				return ErrGroupCallNotGroup
			case "group-call-unavailable":
				return ErrGroupCallUnavailable
			case "group-call-has-bot":
				return ErrGroupCallBotMember
			case "group-call-not-federated":
				return ErrGroupCallNotFederated
			case "busy-caller":
				return calls.ErrBusyCaller
			case "not-participant":
				return ErrNotParticipant
			case "chat-not-found":
				// The owner does not know this chat. That is stale federation
				// state, not a missing key version.
				return ErrGroupCallUnavailable
			case "group-call-key-not-found":
				return ErrGroupCallKeyNotFound
			case "group-call-key-stale":
				return ErrGroupCallKeyStale
			}
		}
		// Older owners answered a missing key version with an uncoded 404.
		// Only key operations may read that as "no key yet".
		if keyOperation && statusErr.Status == http.StatusNotFound {
			return ErrGroupCallKeyNotFound
		}
	}
	if errors.Is(err, federation.ErrNoCommonProtocol) {
		return ErrGroupCallNotFederated
	}

	return ErrGroupCallUnavailable
}

// FederatedGroupCallEvent is the event an owner sends to the replicas of its
// chat. Started carries the card; the other types only describe the call.
type FederatedGroupCallEvent struct {
	Type          string         `json:"type"`
	Call          GroupCallView  `json:"call"`
	Card          *model.Message `json:"card,omitempty"`
	StartedByName string         `json:"startedByName,omitempty"`
}

// Federated group-call event types. The wire values are short: the path
// already names the domain.
const (
	federatedGroupCallStarted = "started"
	federatedGroupCallUpdated = "updated"
	federatedGroupCallEnded   = "ended"
)

// federateGroupCallStarted announces a new call to every peer that hosts a
// member. The card is part of the event, so the replica can store it without a
// separate message sync.
func (s *Service) federateGroupCallStarted(ctx context.Context, chat *model.Chat, card *model.Message, view *GroupCallView) {
	if chat.RemoteServer != "" || s.fed == nil {
		return
	}
	body := map[string]any{
		"type":          federatedGroupCallStarted,
		"call":          *view,
		"card":          card,
		"startedByName": card.FromNick,
	}
	path := federation.Path("groups", chat.ID, "call", "events")
	for _, domain := range s.RelayDomains(chat) {
		s.queueFederation(ctx, domain, http.MethodPost, path, body)
	}
}

// federateGroupCallEvent mirrors an owner-side updated/ended event. Participant
// updates are ephemeral: losing one only delays a key rotation until the next
// webhook, while queuing every participant change would flood the outbox. The
// ended event is durable because a replica must not keep a dead call alive.
func (s *Service) federateGroupCallEvent(ctx context.Context, chat *model.Chat, event string, view *GroupCallView) {
	if chat.RemoteServer != "" || s.fed == nil {
		return
	}
	typ := strings.TrimPrefix(event, "group_call_")
	if typ != federatedGroupCallUpdated && typ != federatedGroupCallEnded {
		return
	}
	body := map[string]any{"type": typ, "call": *view}
	path := federation.Path("groups", chat.ID, "call", "events")
	for _, domain := range s.RelayDomains(chat) {
		if typ == federatedGroupCallUpdated {
			s.postEphemeralGroupCallEvent(ctx, domain, path, body)
			continue
		}
		s.queueFederation(ctx, domain, http.MethodPost, path, body)
	}
}

// groupCallEventTimeout bounds one ephemeral participant update. It is
// shorter than a durable delivery: a missed update is corrected by the next
// webhook or membership change.
const groupCallEventTimeout = 5 * time.Second

// groupCallEventSendSem bounds the in-flight ephemeral fan-out process-wide.
// Dropping an update under saturation is safe; spawning one goroutine per
// participant change is not.
var groupCallEventSendSem = make(chan struct{}, 8)

// postEphemeralGroupCallEvent mirrors a participant update without blocking the
// local broadcast. The durable outbox is deliberately avoided here: a burst of
// join/leave events would flood it, and the next webhook repairs a lost update.
func (s *Service) postEphemeralGroupCallEvent(ctx context.Context, domain, path string, body any) {
	select {
	case groupCallEventSendSem <- struct{}{}:
		go func() {
			defer func() { <-groupCallEventSendSem }()
			sendCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), groupCallEventTimeout)
			defer cancel()
			if _, err := s.fed.Request(sendCtx, http.MethodPost, s.fed.URL(domain, path), body); err != nil {
				log().Warn("ephemeral group call event failed", "domain", domain, "err", err)
			}
		}()
	default:
		log().Warn("ephemeral group call event dropped: sender saturated", "domain", domain)
	}
}

// remoteGroupCallDomains lists the peers that host a member of the chat. The
// local domain is skipped so a loopback-based setup does not talk to itself.
// federateGroupCallKey publishes a wrapped key version to the replicas. The
// key is opaque at the server, so the peers only relay the envelopes.
func (s *Service) federateGroupCallKey(ctx context.Context, chat *model.Chat, callID string, version int, envelopes string) {
	if chat.RemoteServer != "" || s.fed == nil {
		return
	}
	body := map[string]any{
		keyChatID:   chat.ID,
		"version":   version,
		"envelopes": json.RawMessage(envelopes),
	}
	path := federation.Path("group-calls", callID, "key-event")
	for _, domain := range s.RelayDomains(chat) {
		s.queueFederation(ctx, domain, http.MethodPost, path, body)
	}
}

// ApplyFederatedGroupCallEvent applies an owner event to the local replica. The
// peer must own the chat, and a stale start is skipped: the owner already
// replaced that call with a newer one.
func (s *Service) ApplyFederatedGroupCallEvent(ctx context.Context, peer string, event *FederatedGroupCallEvent) error {
	if peer == "" {
		return ErrNotParticipant
	}

	chat, err := s.repos.Chats.GetChatE(ctx, event.Call.ChatID)
	if err != nil {
		return err
	}
	if chat == nil {
		return ErrChatNotFound
	}
	if chat.Type != chatTypeGroup {
		return ErrGroupCallNotGroup
	}
	if chat.RemoteServer != peer {
		return ErrNotParticipant
	}

	existing, _ := s.repos.GroupCalls.GetGroupCall(ctx, event.Call.ID)
	if !validFederatedGroupCallView(chat, &event.Call, existing) {
		log().Warn("federated group call event view rejected",
			"chatID", chat.ID, "callID", event.Call.ID, "startedBy", event.Call.StartedBy)

		return ErrInvalidGroupCallEvent
	}

	call := federatedGroupCallRow(peer, chat.ID, &event.Call)

	switch event.Type {
	case federatedGroupCallStarted:
		return s.applyFederatedGroupCallStarted(ctx, chat, call, event)
	case federatedGroupCallUpdated:
		return s.applyFederatedGroupCallUpdated(ctx, chat, call, event)
	case federatedGroupCallEnded:
		return s.applyFederatedGroupCallEnded(ctx, chat, call, event)
	default:
		return ErrInvalidGroupCallEvent
	}
}

// federatedGroupCallRow builds the replica row from the wire view. The local
// chat id is authoritative for the room name.
func federatedGroupCallRow(peer, chatID string, view *GroupCallView) *model.GroupCall {
	return &model.GroupCall{
		ID: view.ID, ChatID: chatID, Room: liveKitRoom(chatID),
		StartedBy: view.StartedBy, StartedAt: view.StartedAt,
		EndedAt: view.EndedAt, Status: view.Status,
		PeakParticipants: view.PeakParticipants, EndReason: view.EndReason,
		OwnerServer: peer, ParticipantIDs: view.ParticipantIDs, RekeyBy: view.RekeyBy,
	}
}

func (s *Service) applyFederatedGroupCallStarted(ctx context.Context, chat *model.Chat, call *model.GroupCall, event *FederatedGroupCallEvent) error {
	if event.Call.Status != model.GroupCallStatusActive || event.Card == nil {
		return ErrInvalidGroupCallEvent
	}
	if event.Card.ID == "" || event.Card.ChatID != chat.ID ||
		event.Card.CallID != event.Call.ID ||
		event.Card.FromID != event.Call.StartedBy ||
		event.Card.Kind != model.MessageKindGroupCall {

		return ErrInvalidGroupCallEvent
	}

	if !ids.ValidOpaqueID(event.Card.ID) || !ids.ValidOpaqueID(event.Call.ID) {
		return ErrInvalidGroupCallEvent
	}
	card := sanitizeFederatedGroupCallCard(event.Card)

	stopped, err := s.upsertFederatedStartedCall(ctx, chat, call, event)
	if err != nil || stopped {
		return err
	}

	view := groupCallView(call)
	card.GroupCall = &view
	inserted, usable, err := s.ensureFederatedGroupCallCard(ctx, chat, card)
	if err != nil || !usable {
		return err
	}

	// Mark before the local fan-out: two handlers racing on the same started
	// event must produce at most one notification. A crash after the mark can
	// lose the live notification, but never duplicate it; sync/catch-up still
	// repair the card state.
	announced, err := s.repos.GroupCalls.MarkGroupCallStartAnnounced(ctx, event.Call.ID)
	if err != nil {
		log().Warn("failed to mark group call start announced", "callID", event.Call.ID, "err", err)
		return err
	}
	if !announced {
		return nil
	}

	if inserted {
		for _, memberID := range chat.Members {
			s.sendEvent(memberID, sse.Event{Event: eventNewMessage, Data: card})
		}
	}
	// A start that arrives long after the call began is a recovery: send the
	// current state instead of a notification for a call that already started.
	if time.Since(call.StartedAt) > 2*time.Minute {
		s.broadcastGroupCall(ctx, chat.ID, eventGroupCallUpdated, view)
	} else {
		started := groupCallStartedEvent{
			Call:          view,
			CardMessageID: card.ID,
			StartedByName: s.groupCallStarterName(ctx, call, card),
		}
		for _, memberID := range chat.Members {
			s.sendEvent(memberID, sse.Event{Event: eventGroupCallStarted, Data: started})
		}
		// A push for an old call may arrive after it is over; only a fresh
		// start asks offline members to join.
		s.pushGroupCallStarted(ctx, chat, call, card)
	}

	return nil
}

// upsertFederatedStartedCall stores the replica row and reports whether the
// event must stop without announcing: a foreign/ended call or a stale store
// result. A same-start row from join cache, updated, catch-up or lazy read
// keeps its participant snapshot.
func (s *Service) upsertFederatedStartedCall(
	ctx context.Context,
	chat *model.Chat,
	call *model.GroupCall,
	event *FederatedGroupCallEvent,
) (bool, error) {

	if existing, ok := s.repos.GroupCalls.GetGroupCall(ctx, event.Call.ID); ok {
		if s.rejectForeignFederatedCall(chat, existing) {
			return true, nil
		}
		// An ended call id is terminal: a delayed started must not resurrect
		// or re-announce it.
		if existing.Status == model.GroupCallStatusEnded {
			return true, nil
		}
		if existing.StartedAt.Equal(event.Call.StartedAt) {
			// Join cache, updated, catch-up or a lazy read may have created
			// the row with a newer participant snapshot. Keep it.
			call.ParticipantIDs = existing.ParticipantIDs
			call.PeakParticipants = existing.PeakParticipants
			call.StartAnnounced = existing.StartAnnounced
		}
	}

	var replaced *model.GroupCall
	if active, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chat.ID); ok && active.ID != event.Call.ID {
		replaced = active
	}

	stored, err := s.upsertFederatedEventCall(ctx, call)
	if err != nil || !stored {
		return true, err
	}
	if replaced != nil {
		// The store ended the old call inside the upsert; members have to see
		// its end before the replacement starts.
		if old, ok := s.repos.GroupCalls.GetGroupCall(ctx, replaced.ID); ok {
			s.broadcastGroupCall(ctx, chat.ID, eventGroupCallEnded, groupCallView(old))
		}
	}

	return false, nil
}

// ensureFederatedGroupCallCard inserts the card when it is missing. The bools
// report whether this call inserted it and whether the event may continue; a
// card id owned by another chat is a permanent skip, because retrying can never
// make the id point at this chat.
// sanitizeFederatedGroupCallCard bounds the peer-controlled text fields of a
// system call card before it is persisted and fanned out.
func sanitizeFederatedGroupCallCard(card *model.Message) *model.Message {
	sanitized := *card
	sanitized.FromNick = sanitizeFederatedNick(card.FromNick)
	sanitized.Text = sanitizeFederatedDisplayText(card.Text)
	if utf8.RuneCountInString(sanitized.Text) > MaxMessageLen {
		sanitized.Text = string([]rune(sanitized.Text)[:MaxMessageLen])
	}
	if len(sanitized.EncryptedPayload) > MaxEncryptedPayloadLen {
		sanitized.EncryptedPayload = ""
	}
	sanitized.Files = nil
	sanitized.ReplyTo = nil
	sanitized.Location = nil
	sanitized.Mentions = nil
	sanitized.ReplyMarkup = nil
	sanitized.Kind = model.MessageKindGroupCall
	return &sanitized
}

func (s *Service) ensureFederatedGroupCallCard(ctx context.Context, chat *model.Chat, card *model.Message) (bool, bool, error) {
	inserted, err := s.repos.GroupCalls.UpsertGroupCallCard(ctx, card)
	if err != nil {
		if errors.Is(err, store.ErrMessageIDConflict) {
			log().Warn("federated group call card rejected permanently",
				"chatID", chat.ID, "cardID", card.ID, "err", err)

			return false, false, nil
		}
		return false, false, err
	}

	return inserted, true, nil
}

func (s *Service) applyFederatedGroupCallUpdated(ctx context.Context, chat *model.Chat, call *model.GroupCall, event *FederatedGroupCallEvent) error {
	if event.Call.Status != model.GroupCallStatusActive {
		return ErrInvalidGroupCallEvent
	}
	if existing, ok := s.repos.GroupCalls.GetGroupCall(ctx, event.Call.ID); ok {
		if s.rejectForeignFederatedCall(chat, existing) {
			return nil
		}
		if existing.Status == model.GroupCallStatusEnded {
			return nil
		}
	}

	var replaced *model.GroupCall
	if active, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chat.ID); ok && active.ID != event.Call.ID {
		replaced = active
	}

	stored, err := s.upsertFederatedEventCall(ctx, call)
	if err != nil || !stored {
		return err
	}
	if replaced != nil {
		// The upsert ended the previous active replica; members must see it
		// end before the replacement snapshot arrives.
		if old, ok := s.repos.GroupCalls.GetGroupCall(ctx, replaced.ID); ok {
			s.broadcastGroupCall(ctx, chat.ID, eventGroupCallEnded, groupCallView(old))
		}
	}
	s.broadcastGroupCall(ctx, chat.ID, eventGroupCallUpdated, groupCallView(call))

	return nil
}

func (s *Service) applyFederatedGroupCallEnded(ctx context.Context, chat *model.Chat, call *model.GroupCall, event *FederatedGroupCallEvent) error {
	if event.Call.Status != model.GroupCallStatusEnded {
		return ErrInvalidGroupCallEvent
	}
	if existing, ok := s.repos.GroupCalls.GetGroupCall(ctx, event.Call.ID); ok {
		if s.rejectForeignFederatedCall(chat, existing) {
			return nil
		}
		endedAt := time.Now().UTC()
		if event.Call.EndedAt != nil {
			endedAt = *event.Call.EndedAt
		}
		// A duplicate ended event must not re-announce the end: the outbox
		// delivers at least once and a concurrent handler may have won.
		ended, changed, err := s.repos.GroupCalls.EndActiveGroupCall(ctx, existing.ID, event.Call.EndReason, endedAt)
		if err != nil {
			log().Warn("federated replica call could not be ended",
				"chatID", chat.ID, "callID", existing.ID, "err", err)
			return err
		}
		if changed {
			s.broadcastGroupCall(ctx, chat.ID, eventGroupCallEnded, groupCallView(ended))
		}
		return nil
	}

	stored, err := s.upsertFederatedEventCall(ctx, call)
	if err != nil || !stored {
		return err
	}
	s.broadcastGroupCall(ctx, chat.ID, eventGroupCallEnded, groupCallView(call))

	return nil
}

// rejectForeignFederatedCall reports whether the id already belongs to another
// chat. A peer could otherwise update or end a call of an unrelated local
// replica by reusing its id.
func (s *Service) rejectForeignFederatedCall(chat *model.Chat, existing *model.GroupCall) bool {
	if existing.ChatID == chat.ID {
		return false
	}
	log().Warn("federated group call event references a call of another chat",
		"chatID", chat.ID, "callID", existing.ID, "callChatID", existing.ChatID)

	return true
}

// upsertFederatedEventCall reports whether the replica was written. Stale
// events and rows that can never be stored are permanent skips: returning them
// as errors would retry an event that will never become valid.
func (s *Service) upsertFederatedEventCall(ctx context.Context, call *model.GroupCall) (bool, error) {
	err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, call)
	switch {
	case err == nil:
		return true, nil
	case errors.Is(err, store.ErrGroupCallStale):
		return false, nil
	case errors.Is(err, store.ErrGroupCallIDConflict),
		errors.Is(err, store.ErrGroupCallInvalidReplica):

		log().Warn("federated group call event rejected permanently",
			"callID", call.ID, "chatID", call.ChatID, "err", err)
		return false, nil
	}

	return false, err
}

// ApplyFederatedGroupCallKeyEvent relays a key version the owner accepted. The
// chat must be a replica owned by the same peer, and the call must still be
// active: an envelope published after the end is unusable.
func (s *Service) ApplyFederatedGroupCallKeyEvent(ctx context.Context, peer, chatID, callID string, version int, envelopes json.RawMessage) error {
	if peer == "" {
		return ErrNotParticipant
	}

	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return err
	}
	if chat == nil {
		return ErrChatNotFound
	}
	if chat.RemoteServer != peer {
		return ErrNotParticipant
	}
	call, ok := s.repos.GroupCalls.GetGroupCall(ctx, callID)
	if !ok || call.ChatID != chatID {
		return ErrGroupCallNotFound
	}
	if call.Status != model.GroupCallStatusActive {
		return ErrGroupCallNotActive
	}
	if err := validateGroupCallEnvelopes(string(envelopes)); err != nil {
		return err
	}
	if version < 1 {
		return ErrInvalidGroupCallEnvelopes
	}
	if version > 1_000_000 {
		return ErrInvalidGroupCallEnvelopes
	}
	latest, err := s.repos.GroupCalls.LatestGroupCallKeyE(ctx, callID)
	if err != nil {
		return err
	}
	if latest != nil {
		if version <= latest.Version || version > latest.Version+maxGroupCallKeyVersionStep {
			return ErrGroupCallKeyStale
		}
	}
	creator := call.RekeyBy
	if creator == "" {
		creator = call.StartedBy
	}
	if err := s.repos.GroupCalls.PutGroupCallKey(ctx, &model.GroupCallKey{
		CallID: callID, Version: version, Envelopes: string(envelopes),
		CreatedBy: creator, CreatedAt: time.Now().UTC(),
	}); err != nil {
		return err
	}
	event := groupCallKeyEvent{CallID: callID, Version: version, Envelopes: envelopes, CreatedBy: creator}
	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventGroupCallKey, Data: event})
	}

	return nil
}

// putFederatedGroupCallKey forwards a local participant's version to the owner.
func (s *Service) putFederatedGroupCallKey(ctx context.Context, userID string, call *model.GroupCall, version int, envelopes string) error {
	body := map[string]any{
		keyUserID:   userID,
		"version":   version,
		"envelopes": json.RawMessage(envelopes),
	}
	path := federation.Path("group-calls", call.ID, "key")
	if _, _, err := s.doSignedGroupCall(ctx, call.OwnerServer, http.MethodPut, path, body); err != nil {
		return mapFederatedGroupCallError(err, true)
	}

	return nil
}

// getFederatedGroupCallKey reads the latest version from the owner. The owner
// checks that the user is one of its remote members.
func (s *Service) getFederatedGroupCallKey(ctx context.Context, userID string, call *model.GroupCall) (*model.GroupCallKey, error) {
	path := federation.Path("group-calls", call.ID, "key") + "?userId=" + url.QueryEscape(userID)
	data, _, err := s.doSignedGroupCall(ctx, call.OwnerServer, http.MethodGet, path, nil)
	if err != nil {
		return nil, mapFederatedGroupCallError(err, true)
	}
	var body struct {
		Version   int             `json:"version"`
		Envelopes json.RawMessage `json:"envelopes"`
	}
	if err := json.Unmarshal(data, &body); err != nil {
		return nil, ErrGroupCallUnavailable
	}

	return &model.GroupCallKey{
		CallID: call.ID, Version: body.Version, Envelopes: string(body.Envelopes),
	}, nil
}

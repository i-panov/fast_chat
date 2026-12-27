package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/livekit/protocol/auth"

	"fast_chat/calls"
	"fast_chat/config"
	"fast_chat/model"
	"fast_chat/sse"
	"fast_chat/store"
)

var (
	// ErrGroupCallBotMember rejects a group call in a chat with a bot: a bot
	// has no media session and no key path.
	ErrGroupCallBotMember = errors.New("group calls are not available in chats with bots")
	// ErrGroupCallNotFederated means the owner cannot serve federated calls.
	ErrGroupCallNotFederated = errors.New("the chat owner does not support federated group calls")
	// ErrGroupCallFull is returned when the SFU room already holds the cap.
	ErrGroupCallFull = errors.New("group call is full")
	// ErrGroupCallEnded marks a call that can no longer be joined.
	ErrGroupCallEnded = errors.New("group call has ended")
	// ErrGroupCallNotGroup rejects 1-1 and self chats.
	ErrGroupCallNotGroup = errors.New("group calls require a group chat")
	// ErrGroupCallUnavailable means the SFU is not configured on this server.
	ErrGroupCallUnavailable = errors.New("group calls are not configured")
	// ErrGroupCallKeyNotFound means no key version was published yet.
	ErrGroupCallKeyNotFound = errors.New("group call key not found")
	// ErrGroupCallSFUUnavailable marks a LiveKit admin failure.
	ErrGroupCallSFUUnavailable = errors.New("the call server is unavailable")
	// ErrInvalidGroupCallEvent rejects a malformed federated event.
	ErrInvalidGroupCallEvent = errors.New("invalid federated group call event")
)

// groupCallTokenTTL bounds a join token. Rejoining refreshes it; a device that
// stays in a long call calls join again before the token expires.
const groupCallTokenTTL = 2 * time.Hour

// groupCallAdminTimeout bounds one SFU admin round trip. Without it a slow
// SFU holds the join and the busy check for the whole request deadline.
const groupCallAdminTimeout = 5 * time.Second

// groupCallBusyCheckConcurrency bounds simultaneous SFU participant reads
// during the busy check. A user can share many groups with active calls; the
// old loop paid one sequential (two-request) SFU round trip per call, so a
// join waited for the sum of every room. Running checks in a bounded pipeline
// keeps the wait close to one SFU round trip while limiting fan-out.
const groupCallBusyCheckConcurrency = 8

// GroupCallView is the card and join payload. The type lives in model because
// a message card embeds it; the service fills the live fields.
type GroupCallView = model.GroupCallView

// GroupCallJoin is what the client needs to enter the room.
type GroupCallJoin struct {
	Call       GroupCallView `json:"call"`
	Token      string        `json:"token"`
	LiveKitURL string        `json:"livekitUrl"` //nolint:tagliatelle // the public API spells the SFU name as one word
}

type groupCallTokenMetadata struct {
	DisplayName string `json:"displayName,omitempty"`
	AvatarURL   string `json:"avatarUrl,omitempty"`
}

// newGroupCallToken signs a short-lived join token for one identity. The room
// is fixed by the grant, so a leaked token cannot be replayed into another
// chat's call.
//
//nolint:gocritic // read-only config snapshot; the slice header is cheap to copy.
func newGroupCallToken(cfg config.LiveKitConfig, userID, room, displayName, avatarURL string) (string, error) {
	metadata, err := json.Marshal(groupCallTokenMetadata{DisplayName: displayName, AvatarURL: avatarURL})
	if err != nil {
		return "", err
	}

	canPublish := true
	canSubscribe := true

	token := auth.NewAccessToken(cfg.APIKey, cfg.APISecret).
		SetIdentity(userID).
		SetName(displayName).
		SetMetadata(string(metadata)).
		SetValidFor(groupCallTokenTTL)
	token.SetVideoGrant(&auth.VideoGrant{
		RoomJoin:     true,
		Room:         room,
		CanPublish:   &canPublish,
		CanSubscribe: &canSubscribe,
	})

	return token.ToJWT()
}

func newGroupCallID() string {
	return store.GenerateID()
}

func newGroupCallCardID() string {
	return store.GenerateID()
}

// groupCallView builds the view from the stored row, including the persisted
// participant snapshot. A caller that can reach the SFU may replace the live
// counters afterwards; a replica keeps the stored snapshot as authoritative.
func groupCallView(call *model.GroupCall) GroupCallView {
	ids := call.ParticipantIDs
	if ids == nil {
		ids = []string{}
	}

	return GroupCallView{
		ID:               call.ID,
		ChatID:           call.ChatID,
		Room:             call.Room,
		StartedBy:        call.StartedBy,
		Status:           call.Status,
		StartedAt:        call.StartedAt,
		EndedAt:          call.EndedAt,
		EndReason:        call.EndReason,
		ParticipantCount: len(ids),
		PeakParticipants: call.PeakParticipants,
		ParticipantIDs:   ids,
		RekeyBy:          call.RekeyBy,
	}
}

// groupCallIsReplica reports whether the row is a cache of another server's
// call. Such a row must never touch the local SFU.
func (s *Service) groupCallIsReplica(call *model.GroupCall) bool {
	return call.OwnerServer != "" && call.OwnerServer != s.ServerDomain()
}

// liveKitAdmin is the subset of calls.LiveKitAdmin the service needs. It is
// declared here so tests can supply a fake without an SFU.
type liveKitAdmin = calls.LiveKitAdmin

// SetLiveKitAdmin attaches the SFU room control. A nil admin disables group
// calls, like a nil call manager disables 1-1 calls.
func (s *Service) SetLiveKitAdmin(admin liveKitAdmin) {
	s.livekit = admin
}

// JoinGroupCall starts the call if the chat has none, then returns a join
// token. Rejoining an active call is idempotent and refreshes the token. A
// chat owned by another server is proxied to its owner.
func (s *Service) JoinGroupCall(ctx context.Context, userID, chatID string) (GroupCallJoin, error) {
	chat, err := s.Chat(ctx, chatID)
	if err != nil {
		return GroupCallJoin{}, err
	}
	if chat.Type != chatTypeGroup {
		return GroupCallJoin{}, ErrGroupCallNotGroup
	}
	if !IsMember(chat, userID) {
		return GroupCallJoin{}, ErrNotParticipant
	}
	if chat.RemoteServer != "" && chat.RemoteServer != s.ServerDomain() {
		if err := s.ensureGroupCallable(ctx, chat); err != nil {
			return GroupCallJoin{}, err
		}
		if err := s.checkGroupCallCallerBusy(ctx, userID, chat.ID); err != nil {
			return GroupCallJoin{}, err
		}

		return s.joinFederatedGroupCall(ctx, userID, chat)
	}

	displayName, avatarURL := s.groupCallIdentity(ctx, userID)
	if s.chatHasRemoteMembers(chat) {
		avatarURL = ""
	}

	return s.joinGroupCall(ctx, chat, userID, displayName, avatarURL)
}

// joinGroupCall runs the owner-side join. displayName and avatarURL come from
// the local profile for a local member, or from the peer's server for a
// federated member; a federated group never exposes an avatar URL.
func (s *Service) joinGroupCall(ctx context.Context, chat *model.Chat, userID, displayName, avatarURL string) (GroupCallJoin, error) {
	if chat.Type != chatTypeGroup {
		return GroupCallJoin{}, ErrGroupCallNotGroup
	}
	if !IsMember(chat, userID) {
		return GroupCallJoin{}, ErrNotParticipant
	}
	if err := s.ensureGroupCallable(ctx, chat); err != nil {
		return GroupCallJoin{}, err
	}
	if err := s.checkGroupCallCallerBusy(ctx, userID, chat.ID); err != nil {
		return GroupCallJoin{}, err
	}
	if s.livekit == nil || s.cfg == nil || !s.cfg.LiveKit.Enabled {
		return GroupCallJoin{}, ErrGroupCallUnavailable
	}

	room := liveKitRoom(chat.ID)

	adminCtx, cancel := context.WithTimeout(ctx, groupCallAdminTimeout)
	participants, err := s.groupCallLiveParticipants(adminCtx, chat, room)
	cancel()
	if err != nil {
		return GroupCallJoin{}, fmt.Errorf("%w: %w", ErrGroupCallSFUUnavailable, err)
	}

	alreadyConnected := slices.ContainsFunc(participants, func(p calls.LiveKitParticipant) bool {
		return p.Identity == userID
	})
	if !s.reserveGroupCallSeat(room, userID, len(participants), !alreadyConnected) {
		return GroupCallJoin{}, ErrGroupCallFull
	}

	call, card, created, err := s.repos.GroupCalls.CreateGroupCallWithCreated(ctx, chat.ID, userID, displayName, newGroupCallID(), newGroupCallCardID())
	if err != nil {
		return GroupCallJoin{}, err
	}
	if call.Status != model.GroupCallStatusActive {
		return GroupCallJoin{}, ErrGroupCallEnded
	}

	token, err := newGroupCallToken(s.cfg.LiveKit, userID, room, displayName, avatarURL)
	if err != nil {
		return GroupCallJoin{}, err
	}

	ids := groupCallParticipantIDs(participants, userID, alreadyConnected)
	view := groupCallView(call)
	view.ParticipantIDs = ids
	view.ParticipantCount = len(ids)
	if view.ParticipantCount > view.PeakParticipants {
		view.PeakParticipants = view.ParticipantCount
	}
	view.RekeyBy = groupCallRekeyBy(participants, call.StartedBy)
	if err := s.repos.GroupCalls.MergeGroupCallParticipants(ctx, call.ID, ids, view.PeakParticipants); err != nil {
		log().Warn("failed to merge group call participants", "call", call.ID, "err", err)
	}
	if err := s.repos.GroupCalls.SetGroupCallRekeyBy(ctx, call.ID, view.RekeyBy); err != nil {
		log().Warn("failed to persist group call rekey owner", "call", call.ID, "err", err)
	}

	if created {
		s.notifyGroupCallStarted(ctx, chat, call, card, &view)
	}

	return GroupCallJoin{
		Call:       view,
		Token:      token,
		LiveKitURL: s.cfg.LiveKit.URL,
	}, nil
}

// reserveGroupCallSeat counts live participants plus pending joins (tokens
// issued but the SFU connection not reported yet). Reservations expire quickly
// and are dropped once the participant appears in the SFU list.
func (s *Service) reserveGroupCallSeat(room, userID string, liveParticipants int, newSeat bool) bool {
	const reservationTTL = 90 * time.Second
	now := time.Now()
	s.groupCallReserveMu.Lock()
	defer s.groupCallReserveMu.Unlock()
	if s.groupCallReserved == nil {
		s.groupCallReserved = make(map[string]map[string]time.Time)
	}
	pending := s.groupCallReserved[room]
	if pending == nil {
		pending = make(map[string]time.Time)
		s.groupCallReserved[room] = pending
	}
	for id, expiry := range pending {
		if !expiry.After(now) {
			delete(pending, id)
		}
	}
	_, alreadyReserved := pending[userID]
	limit := s.groupCallCap()
	if newSeat && !alreadyReserved && liveParticipants+len(pending) >= limit {
		return false
	}
	pending[userID] = now.Add(reservationTTL)
	return true
}

// clearGroupCallSeat drops the reservation once the participant is live.
func (s *Service) clearGroupCallSeat(room, userID string) {
	s.groupCallReserveMu.Lock()
	defer s.groupCallReserveMu.Unlock()
	if pending := s.groupCallReserved[room]; pending != nil {
		delete(pending, userID)
	}
}

// checkGroupCallCallerBusy enforces one media session per user. The current
// chat is excluded: rejoining it is idempotent and must still refresh the
// token. Any other live call blocks the caller.
func (s *Service) checkGroupCallCallerBusy(ctx context.Context, userID, chatID string) error {
	if s.mediaBusy(ctx, userID, chatID) {
		return calls.ErrBusyCaller
	}

	return nil
}

// chatHasRemoteMembers reports whether the group spans federation. Such a
// call must not hand a local file URL to remote participants.
func (s *Service) chatHasRemoteMembers(chat *model.Chat) bool {
	for _, memberID := range chat.Members {
		domain := s.remoteServerFromID(memberID)
		if domain != "" && domain != s.ServerDomain() {
			return true
		}
	}

	return false
}

// groupCallParticipantIDs returns the snapshot to persist: the live members
// plus the joining user when the SFU has not reported the new connection yet.
func groupCallParticipantIDs(participants []calls.LiveKitParticipant, userID string, connected bool) []string {
	ids := make([]string, 0, len(participants)+1)
	for _, participant := range participants {
		ids = append(ids, participant.Identity)
	}
	if !connected {
		ids = append(ids, userID)
	}

	return ids
}

// userInGroupCall tells whether the user is connected to any live call. A
// locally owned call is resolved from the SFU, which is authoritative for its
// room. A replica is resolved from the participant snapshot the owner stored:
// this server has no SFU state for that room. A live call whose room the SFU
// cannot describe is skipped, so a broken SFU never blocks a direct call that
// would otherwise work.
func (s *Service) userInGroupCall(ctx context.Context, userID string) bool {
	return s.userInGroupCallExcept(ctx, userID, "")
}

// userInGroupCallExcept is userInGroupCall with one chat already resolved by
// the caller. Skipping it avoids repeating an SFU round trip for that room.
type groupCallBusyCheck struct {
	chat *model.Chat
	room string
}

// userInGroupCallExcept is userInGroupCall with one chat already resolved by
// the caller. Skipping it avoids repeating an SFU round trip for that room.
func (s *Service) userInGroupCallExcept(ctx context.Context, userID, exceptChatID string) bool {
	callsList, err := s.repos.GroupCalls.ActiveGroupCalls(ctx)
	if err != nil {
		log().Warn("failed to list group calls for the busy check", "err", err)

		return false
	}
	chatsByID, err := s.groupCallBusyChats(ctx, callsList, exceptChatID)
	if err != nil {
		log().Warn("failed to load chats for the busy check", "err", err)

		return false
	}
	sfuReady := s.livekit != nil && s.cfg != nil && s.cfg.LiveKit.Enabled
	replicaBusy, local := s.planGroupCallBusyChecks(callsList, chatsByID, userID, exceptChatID, sfuReady)
	if replicaBusy {
		return true
	}
	if len(local) == 0 {
		return false
	}
	return s.runGroupCallBusyChecks(ctx, userID, local)
}

func (s *Service) groupCallBusyChats(
	ctx context.Context,
	callsList []model.GroupCall,
	exceptChatID string,
) (map[string]*model.Chat, error) {

	chatIDs := make([]string, 0, len(callsList))
	seenChats := make(map[string]struct{}, len(callsList))
	for i := range callsList {
		chatID := callsList[i].ChatID
		if chatID == exceptChatID {
			continue
		}
		if _, ok := seenChats[chatID]; ok {
			continue
		}
		seenChats[chatID] = struct{}{}
		chatIDs = append(chatIDs, chatID)
	}
	if len(chatIDs) == 0 {
		return map[string]*model.Chat{}, nil
	}
	chatList, err := s.repos.Chats.GetChatsByIDs(ctx, chatIDs)
	if err != nil {
		return nil, err
	}
	chatByID := make(map[string]*model.Chat, len(chatList))
	for i := range chatList {
		chatByID[chatList[i].ID] = &chatList[i]
	}
	return chatByID, nil
}

func (s *Service) planGroupCallBusyChecks(
	callsList []model.GroupCall,
	chatsByID map[string]*model.Chat,
	userID, exceptChatID string,
	sfuReady bool,
) (bool, []groupCallBusyCheck) {

	local := make([]groupCallBusyCheck, 0, len(callsList))
	for i := range callsList {
		call := &callsList[i]
		if call.ChatID == exceptChatID {
			continue
		}
		// A replica's snapshot may be stale or outlive its chat, so membership
		// is checked here too: the owner filtered its own members, and this
		// server may have removed one since.
		chat := chatsByID[call.ChatID]
		if chat == nil || !IsMember(chat, userID) {
			continue
		}
		if s.groupCallIsReplica(call) {
			if slices.Contains(call.ParticipantIDs, userID) {
				return true, nil
			}
			continue
		}
		if sfuReady {
			local = append(local, groupCallBusyCheck{chat: chat, room: call.Room})
		}
	}
	return false, local
}

func (s *Service) runGroupCallBusyChecks(
	ctx context.Context,
	userID string,
	local []groupCallBusyCheck,
) bool {

	adminCtx, cancel := context.WithTimeout(ctx, groupCallAdminTimeout)
	defer cancel()

	jobs := make(chan groupCallBusyCheck, len(local))
	for _, check := range local {
		jobs <- check
	}
	close(jobs)

	workers := min(groupCallBusyCheckConcurrency, len(local))
	var wg sync.WaitGroup
	var found atomic.Bool
	wg.Add(workers)
	for range workers {
		go func() {
			defer wg.Done()
			for check := range jobs {
				if !found.Load() && adminCtx.Err() == nil &&
					s.groupCallRoomContainsUser(adminCtx, check, userID) {

					if found.CompareAndSwap(false, true) {
						cancel()
					}
				}
			}
		}()
	}
	wg.Wait()

	return found.Load()
}

func (s *Service) groupCallRoomContainsUser(
	ctx context.Context,
	check groupCallBusyCheck,
	userID string,
) bool {

	participants, err := s.groupCallLiveParticipants(ctx, check.chat, check.room)
	if err != nil {
		if ctx.Err() == nil {
			log().Warn("failed to read group call participants for the busy check", "room", check.room, "err", err)
		}
		return false
	}
	return slices.ContainsFunc(participants, func(p calls.LiveKitParticipant) bool {
		return p.Identity == userID
	})
}

// ensureGroupCallable rejects bots; federated members are allowed because the
// owner issues their token and the card stores their supplied display name.
func (s *Service) ensureGroupCallable(ctx context.Context, chat *model.Chat) error {
	for _, memberID := range chat.Members {
		profile, err := s.repos.Users.GetUserByIDE(ctx, memberID)
		if err != nil {
			return err
		}
		if profile != nil && profile.IsBot {
			return ErrGroupCallBotMember
		}
	}

	return nil
}

func (s *Service) groupCallCap() int {
	if s.cfg.LiveKit.MaxParticipants > 0 {
		return s.cfg.LiveKit.MaxParticipants
	}

	return config.MaxLiveKitParticipants
}

// groupCallParticipants treats a room that does not exist yet as empty: the
// first join creates it when the client connects.
func (s *Service) groupCallParticipants(ctx context.Context, room string) ([]calls.LiveKitParticipant, error) {
	exists, err := s.livekit.RoomExists(ctx, room)
	if err != nil {
		return nil, err
	}
	if !exists {
		return nil, nil
	}

	return s.livekit.Participants(ctx, room)
}

// groupCallLiveParticipants intersects the SFU list with the current chat
// membership. A participant removed from the chat may still hold a valid JWT
// and stay connected; it must not count towards the cap, peak or rekey owner.
func (s *Service) groupCallLiveParticipants(ctx context.Context, chat *model.Chat, room string) ([]calls.LiveKitParticipant, error) {
	participants, err := s.groupCallParticipants(ctx, room)
	if err != nil {
		return nil, err
	}

	members := make(map[string]struct{}, len(chat.Members))
	for _, memberID := range chat.Members {
		members[memberID] = struct{}{}
	}

	allowed := participants[:0]
	for _, participant := range participants {
		if _, ok := members[participant.Identity]; ok {
			allowed = append(allowed, participant)
		}
	}

	return allowed, nil
}

func (s *Service) groupCallIdentity(ctx context.Context, userID string) (string, string) {
	user, err := s.repos.Users.GetUserByIDE(ctx, userID)
	if err != nil {
		log().Warn("failed to load group call user identity", "userID", userID, "err", err)

		return userID, ""
	}
	if user == nil {
		return userID, ""
	}

	avatarURL := ""
	if user.AvatarFileID != "" {
		avatarURL = "/api/files/" + user.AvatarFileID
	}

	name := user.DisplayName
	if name == "" {
		name = user.Username
	}

	return name, avatarURL
}

// groupCallRekeyBy picks the earliest connected device as the owner of the
// next key version. Without participants the starter publishes the first key.
func groupCallRekeyBy(participants []calls.LiveKitParticipant, starterID string) string {
	earliest := calls.LiveKitParticipant{}
	for _, participant := range participants {
		if earliest.Identity == "" || participant.JoinedAt.Before(earliest.JoinedAt) {
			earliest = participant
		}
	}

	if earliest.Identity == "" {
		return starterID
	}

	return earliest.Identity
}

func liveKitRoom(chatID string) string {
	return "chat:" + chatID
}

var (
	// ErrGroupCallKeyStale is the service-level alias of the store sentinel;
	// transport maps it to 409.
	ErrGroupCallKeyStale = store.ErrGroupCallKeyStale
	// ErrGroupCallNotFound marks a missing call in key operations.
	ErrGroupCallNotFound = store.ErrGroupCallNotFound
	// ErrGroupCallNotActive rejects key publication after the call ended.
	ErrGroupCallNotActive = store.ErrGroupCallNotActive
	// ErrInvalidGroupCallEnvelopes means the envelope payload is not a JSON
	// array or exceeds the size bound.
	ErrInvalidGroupCallEnvelopes = errors.New("group call envelopes must be a JSON array under 64 KiB")
	// ErrGroupCallKeyForbidden means a chat member tried to publish a key
	// version without being the designated rekey owner.
	ErrGroupCallKeyForbidden = errors.New("only the designated rekey owner may publish group call keys")
)

const (
	maxGroupCallEnvelopes = 64 << 10
	eventGroupCallKey     = "group_call_key"
)

// groupCallKeyEvent is the SSE payload for a new key version. Envelopes stay
// opaque: each device picks its own entry and ignores the rest.
type groupCallKeyEvent struct {
	CallID    string          `json:"callId"`
	Version   int             `json:"version"`
	Envelopes json.RawMessage `json:"envelopes"`
	CreatedBy string          `json:"createdBy,omitempty"`
}

// maxGroupCallKeyVersionStep bounds a single version jump so one member cannot
// pin the version near the integer limit and block every later rotation.
const maxGroupCallKeyVersionStep = 100

// PutGroupCallKey publishes a new E2EE key version for an active call. The
// caller must be a chat member; a LiveKit connection is not required yet,
// because version 1 is published before anyone connects.
func (s *Service) PutGroupCallKey(ctx context.Context, userID, callID string, version int, envelopes string) error {
	call, ok := s.repos.GroupCalls.GetGroupCall(ctx, callID)
	if !ok {
		return ErrGroupCallNotFound
	}
	if call.Status != model.GroupCallStatusActive {
		return ErrGroupCallNotActive
	}

	chat, err := s.repos.Chats.GetChatE(ctx, call.ChatID)
	if err != nil {
		return err
	}
	if chat == nil {
		return ErrChatNotFound
	}
	if chat.Type != chatTypeGroup {
		return ErrGroupCallNotGroup
	}
	if !IsMember(chat, userID) {
		return ErrNotParticipant
	}

	if err := validateGroupCallEnvelopes(envelopes); err != nil {
		return err
	}
	if version < 1 {
		return ErrInvalidGroupCallEnvelopes
	}

	// A replica has no key store of its own: the owner is authoritative for
	// the call and for the envelope history.
	if s.groupCallIsReplica(call) {
		return s.putFederatedGroupCallKey(ctx, userID, call, version, envelopes)
	}

	// Only the designated rekey owner may publish; without participants the
	// starter is the owner. Publishing from any member let a malicious member
	// replace the key with envelopes only for themselves and strangle the call.
	owner := call.RekeyBy
	if owner == "" {
		owner = call.StartedBy
	}
	if owner != "" && userID != owner {
		return ErrGroupCallKeyForbidden
	}
	latest, err := s.repos.GroupCalls.LatestGroupCallKeyE(ctx, callID)
	if err != nil {
		return err
	}
	if latest != nil {
		if version <= latest.Version || version > latest.Version+maxGroupCallKeyVersionStep {
			return ErrGroupCallKeyStale
		}
	} else if version != 1 {
		return ErrGroupCallKeyStale
	}

	if err := s.repos.GroupCalls.PutGroupCallKey(ctx, &model.GroupCallKey{
		CallID:    callID,
		Version:   version,
		Envelopes: envelopes,
		CreatedBy: userID,
		CreatedAt: time.Now().UTC(),
	}); err != nil {
		return err
	}

	event := groupCallKeyEvent{CallID: callID, Version: version, Envelopes: json.RawMessage(envelopes), CreatedBy: userID}
	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventGroupCallKey, Data: event})
	}

	s.federateGroupCallKey(ctx, chat, callID, version, envelopes)

	return nil
}

// LatestGroupCallKey returns the newest envelopes for a member. The call may
// already be ended: reading ciphertext is harmless and keeps the card view
// simple, but only members of its chat may do it.
func (s *Service) LatestGroupCallKey(ctx context.Context, userID, callID string) (*model.GroupCallKey, error) {
	call, ok := s.repos.GroupCalls.GetGroupCall(ctx, callID)
	if !ok {
		return nil, ErrGroupCallNotFound
	}

	chat, err := s.repos.Chats.GetChatE(ctx, call.ChatID)
	if err != nil {
		return nil, err
	}
	if chat == nil {
		return nil, ErrChatNotFound
	}
	if chat.Type != chatTypeGroup {
		return nil, ErrGroupCallNotGroup
	}
	if !IsMember(chat, userID) {
		return nil, ErrNotParticipant
	}

	if s.groupCallIsReplica(call) {
		return s.getFederatedGroupCallKey(ctx, userID, call)
	}

	key, err := s.repos.GroupCalls.LatestGroupCallKeyE(ctx, callID)
	if err != nil {
		return nil, err
	}
	if key == nil {
		return nil, ErrGroupCallKeyNotFound
	}

	return key, nil
}

func validateGroupCallEnvelopes(envelopes string) error {
	if len(envelopes) > maxGroupCallEnvelopes {
		return ErrInvalidGroupCallEnvelopes
	}
	trimmed := strings.TrimSpace(envelopes)
	if trimmed == "" || trimmed[0] != '[' {
		return ErrInvalidGroupCallEnvelopes
	}

	var list []json.RawMessage
	if err := json.Unmarshal([]byte(envelopes), &list); err != nil || list == nil {
		return ErrInvalidGroupCallEnvelopes
	}

	return nil
}

// GroupCallForChat returns the active call of a chat for its members. The bool
// is false when the chat has no call. A replica's counters come from the stored
// owner snapshot; a failed owner read is logged and reported as "no call"
// instead of an HTTP error, so the card still renders.
func (s *Service) GroupCallForChat(ctx context.Context, userID, chatID string) (*GroupCallView, bool, error) {
	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return nil, false, err
	}
	if chat == nil {
		return nil, false, ErrChatNotFound
	}
	if chat.Type != chatTypeGroup {
		return nil, false, ErrGroupCallNotGroup
	}
	if !IsMember(chat, userID) {
		return nil, false, ErrNotParticipant
	}

	call, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID)
	if !ok {
		if chat.Type == chatTypeGroup && chat.RemoteServer != "" && chat.RemoteServer != s.ServerDomain() {
			view, found, err := s.federatedGroupCallForChat(ctx, userID, chat)
			if err != nil {
				log().Warn("federated group call read failed", "chatID", chat.ID, "err", err)

				return nil, false, nil
			}
			if found {
				return &view, true, nil
			}
		}

		return nil, false, nil
	}

	view := s.groupCallViewWithLive(ctx, call)

	return &view, true, nil
}

// GroupCallByID returns any call, active or ended, to the members of its chat.
func (s *Service) GroupCallByID(ctx context.Context, userID, callID string) (*GroupCallView, error) {
	call, ok := s.repos.GroupCalls.GetGroupCall(ctx, callID)
	if !ok {
		return nil, ErrGroupCallNotFound
	}

	chat, err := s.repos.Chats.GetChatE(ctx, call.ChatID)
	if err != nil {
		return nil, err
	}
	if chat == nil {
		return nil, ErrChatNotFound
	}
	if chat.Type != chatTypeGroup {
		return nil, ErrGroupCallNotGroup
	}
	if !IsMember(chat, userID) {
		return nil, ErrNotParticipant
	}

	view := s.groupCallViewWithLive(ctx, call)

	return &view, nil
}

func (s *Service) groupCallViewWithLive(ctx context.Context, call *model.GroupCall) GroupCallView {
	view := groupCallView(call)
	if s.groupCallIsReplica(call) {
		return view
	}
	if s.livekit == nil || s.cfg == nil || !s.cfg.LiveKit.Enabled {
		return view
	}

	chat, err := s.repos.Chats.GetChatE(ctx, call.ChatID)
	if err != nil {
		log().Warn("failed to load chat for live group call view", "chatID", call.ChatID, "err", err)

		return view
	}
	if chat == nil {
		return view
	}
	participants, err := s.groupCallLiveParticipants(ctx, chat, call.Room)
	if err != nil {
		log().Warn("failed to read livekit participants", "room", call.Room, "err", err)
		return view
	}

	view.ParticipantCount = len(participants)
	view.RekeyBy = groupCallRekeyBy(participants, call.StartedBy)

	return view
}

// attachGroupCallViews embeds the stored call into group-call cards, so a
// timeline does not fetch each card separately. A locally owned active call
// also fetches live counters; a replica renders its stored snapshot, because
// this server does not own that room's SFU.
func (s *Service) attachGroupCallViews(ctx context.Context, messages []model.Message) {
	ids := make([]string, 0, len(messages))
	for i := range messages {
		if messages[i].Kind == model.MessageKindGroupCall && messages[i].CallID != "" {
			ids = append(ids, messages[i].CallID)
		}
	}
	if len(ids) == 0 {
		return
	}

	callsByID, err := s.repos.GroupCalls.GroupCallsByIDs(ctx, ids)
	if err != nil {
		log().Warn("failed to load the calls of cards", "err", err)
		return
	}

	for index := range messages {
		if messages[index].Kind != model.MessageKindGroupCall {
			continue
		}
		call, ok := callsByID[messages[index].CallID]
		if !ok {
			continue
		}
		view := groupCallView(call)
		if call.Status == model.GroupCallStatusActive && !s.groupCallIsReplica(call) {
			// The card shows the live count on a page load too; an ended card
			// keeps its stored peak/duration.
			view = s.groupCallViewWithLive(ctx, call)
		}
		messages[index].GroupCall = &view
	}
}

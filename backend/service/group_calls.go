package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/livekit/protocol/auth"

	"fast_chat/calls"
	"fast_chat/config"
	"fast_chat/model"
	"fast_chat/sse"
	"fast_chat/store"
)

var (
	// ErrGroupCallNotLocal rejects group calls in chats that contain bots or
	// federated users: v1 only runs fully local groups.
	ErrGroupCallNotLocal = errors.New("group calls are only available for local groups")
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
)

// groupCallTokenTTL bounds a join token. Rejoining refreshes it; a device that
// stays in a long call calls join again before the token expires.
const groupCallTokenTTL = 2 * time.Hour

// groupCallAdminTimeout bounds one SFU admin round trip. Without it a slow
// SFU holds the join and the busy check for the whole request deadline.
const groupCallAdminTimeout = 5 * time.Second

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

// groupCallView builds the stored part of the view. Live counters are added by
// the caller, which is the only layer that can reach the SFU.
func groupCallView(call *model.GroupCall) GroupCallView {
	return GroupCallView{
		ID:               call.ID,
		ChatID:           call.ChatID,
		Room:             call.Room,
		StartedBy:        call.StartedBy,
		Status:           call.Status,
		StartedAt:        call.StartedAt,
		EndedAt:          call.EndedAt,
		EndReason:        call.EndReason,
		PeakParticipants: call.PeakParticipants,
	}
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
// token. Rejoining an active call is idempotent and refreshes the token.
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
	// A device in a direct call must not open a second media session: the
	// microphone and camera are already in use, and the user would have two
	// call interfaces. CurrentCall includes a federated shadow, so a callee
	// whose call is owned by another server is busy here too.
	if s.calls != nil {
		if current, ok := s.CurrentCall(ctx, userID); ok && current.State != calls.StateEnded {
			return GroupCallJoin{}, calls.ErrBusyCaller
		}
	}
	if err := s.ensureLocalGroupCall(ctx, chat); err != nil {
		return GroupCallJoin{}, err
	}
	if s.livekit == nil || s.cfg == nil || !s.cfg.LiveKit.Enabled {
		return GroupCallJoin{}, ErrGroupCallUnavailable
	}

	room := liveKitRoom(chatID)

	_, hadCall := s.store.GetActiveGroupCall(ctx, chatID)

	adminCtx, cancel := context.WithTimeout(ctx, groupCallAdminTimeout)
	participants, err := s.groupCallLiveParticipants(adminCtx, chat, room)
	cancel()
	if err != nil {
		return GroupCallJoin{}, fmt.Errorf("%w: %w", ErrGroupCallSFUUnavailable, err)
	}

	alreadyConnected := slices.ContainsFunc(participants, func(p calls.LiveKitParticipant) bool {
		return p.Identity == userID
	})
	if limit := s.groupCallCap(); !alreadyConnected && len(participants) >= limit {
		return GroupCallJoin{}, ErrGroupCallFull
	}

	call, card, err := s.store.CreateGroupCall(ctx, chatID, userID, newGroupCallID(), newGroupCallCardID())
	if err != nil {
		return GroupCallJoin{}, err
	}
	if call.Status != model.GroupCallStatusActive {
		return GroupCallJoin{}, ErrGroupCallEnded
	}

	displayName, avatarURL := s.groupCallIdentity(ctx, userID)

	token, err := newGroupCallToken(s.cfg.LiveKit, userID, room, displayName, avatarURL)
	if err != nil {
		return GroupCallJoin{}, err
	}

	view := groupCallView(call)
	view.ParticipantCount = len(participants)
	if !alreadyConnected {
		view.ParticipantCount++
	}
	if view.ParticipantCount > view.PeakParticipants {
		view.PeakParticipants = view.ParticipantCount
		if err := s.store.SetGroupCallPeak(ctx, call.ID, view.ParticipantCount); err != nil {
			log().Warn("failed to update group call peak", "call", call.ID, "err", err)
		}
	}
	view.RekeyBy = groupCallRekeyBy(participants, call.StartedBy)

	if !hadCall {
		s.notifyGroupCallStarted(ctx, chat, call, card, &view)
	}

	return GroupCallJoin{
		Call:       view,
		Token:      token,
		LiveKitURL: s.cfg.LiveKit.URL,
	}, nil
}

// userInGroupCall tells whether the user is connected to any live SFU room.
// The database does not track membership: the SFU does. A live call whose
// room the SFU cannot describe is skipped, so a broken SFU never blocks a
// direct call that would otherwise work.
func (s *Service) userInGroupCall(ctx context.Context, userID string) bool {
	if s.livekit == nil || s.cfg == nil || !s.cfg.LiveKit.Enabled {
		return false
	}

	callsList, err := s.store.ActiveGroupCalls(ctx)
	if err != nil {
		log().Warn("failed to list group calls for the busy check", "err", err)

		return false
	}

	adminCtx, cancel := context.WithTimeout(ctx, groupCallAdminTimeout)
	defer cancel()

	for callIndex := range callsList {
		groupCall := &callsList[callIndex]

		chat, ok := s.store.GetChat(ctx, groupCall.ChatID)
		if !ok || !IsMember(chat, userID) {
			continue
		}

		participants, err := s.groupCallLiveParticipants(adminCtx, chat, groupCall.Room)
		if err != nil {
			log().Warn("failed to read group call participants for the busy check", "room", groupCall.Room, "err", err)

			continue
		}

		connected := slices.ContainsFunc(participants, func(p calls.LiveKitParticipant) bool {
			return p.Identity == userID
		})
		if connected {
			return true
		}
	}

	return false
}

// ensureLocalGroupCall rejects bots and federated members. Their devices have
// no envelope key path and their presence would break the local-only scope.
func (s *Service) ensureLocalGroupCall(ctx context.Context, chat *model.Chat) error {
	for _, memberID := range chat.Members {
		profile, ok := s.store.GetUserByID(ctx, memberID)
		if !ok || profile.IsBot || domainOfUserID(memberID) != s.ServerDomain() {
			return ErrGroupCallNotLocal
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
	user, ok := s.store.GetUserByID(ctx, userID)
	if !ok {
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
}

// PutGroupCallKey publishes a new E2EE key version for an active call. The
// caller must be a chat member; a LiveKit connection is not required yet,
// because version 1 is published before anyone connects.
func (s *Service) PutGroupCallKey(ctx context.Context, userID, callID string, version int, envelopes string) error {
	call, ok := s.store.GetGroupCall(ctx, callID)
	if !ok {
		return ErrGroupCallNotFound
	}
	if call.Status != model.GroupCallStatusActive {
		return ErrGroupCallNotActive
	}

	chat, ok := s.store.GetChat(ctx, call.ChatID)
	if !ok {
		return ErrChatNotFound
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

	if err := s.store.PutGroupCallKey(ctx, &model.GroupCallKey{
		CallID:    callID,
		Version:   version,
		Envelopes: envelopes,
		CreatedBy: userID,
		CreatedAt: time.Now().UTC(),
	}); err != nil {
		return err
	}

	event := groupCallKeyEvent{CallID: callID, Version: version, Envelopes: json.RawMessage(envelopes)}
	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventGroupCallKey, Data: event})
	}

	return nil
}

// LatestGroupCallKey returns the newest envelopes for a member. The call may
// already be ended: reading ciphertext is harmless and keeps the card view
// simple, but only members of its chat may do it.
func (s *Service) LatestGroupCallKey(ctx context.Context, userID, callID string) (*model.GroupCallKey, error) {
	call, ok := s.store.GetGroupCall(ctx, callID)
	if !ok {
		return nil, ErrGroupCallNotFound
	}

	chat, ok := s.store.GetChat(ctx, call.ChatID)
	if !ok {
		return nil, ErrChatNotFound
	}
	if !IsMember(chat, userID) {
		return nil, ErrNotParticipant
	}

	key, ok := s.store.LatestGroupCallKey(ctx, callID)
	if !ok {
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
// is false when the chat has no call. Live counters come from the SFU; when it
// is unreachable the stored view is still returned, because the card must
// render.
func (s *Service) GroupCallForChat(ctx context.Context, userID, chatID string) (*GroupCallView, bool, error) {
	chat, ok := s.store.GetChat(ctx, chatID)
	if !ok {
		return nil, false, ErrChatNotFound
	}
	if !IsMember(chat, userID) {
		return nil, false, ErrNotParticipant
	}

	call, ok := s.store.GetActiveGroupCall(ctx, chatID)
	if !ok {
		return nil, false, nil
	}

	view := s.groupCallViewWithLive(ctx, call)

	return &view, true, nil
}

// GroupCallByID returns any call, active or ended, to the members of its chat.
func (s *Service) GroupCallByID(ctx context.Context, userID, callID string) (*GroupCallView, error) {
	call, ok := s.store.GetGroupCall(ctx, callID)
	if !ok {
		return nil, ErrGroupCallNotFound
	}

	chat, ok := s.store.GetChat(ctx, call.ChatID)
	if !ok {
		return nil, ErrChatNotFound
	}
	if !IsMember(chat, userID) {
		return nil, ErrNotParticipant
	}

	view := s.groupCallViewWithLive(ctx, call)

	return &view, nil
}

func (s *Service) groupCallViewWithLive(ctx context.Context, call *model.GroupCall) GroupCallView {
	view := groupCallView(call)
	if s.livekit == nil || s.cfg == nil || !s.cfg.LiveKit.Enabled {
		return view
	}

	chat, ok := s.store.GetChat(ctx, call.ChatID)
	if !ok {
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
// timeline does not fetch each card separately. Live counters stay at zero:
// the chat-level active call and the SSE events carry them.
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

	callsByID, err := s.store.GroupCallsByIDs(ctx, ids)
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
		if call.Status == model.GroupCallStatusActive {
			// The card shows the live count on a page load too; an ended card
			// keeps its stored peak/duration.
			view = s.groupCallViewWithLive(ctx, call)
		}
		messages[index].GroupCall = &view
	}
}

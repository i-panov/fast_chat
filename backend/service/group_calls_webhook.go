package service

import (
	"context"
	"encoding/json"
	"time"

	"github.com/livekit/protocol/livekit"

	"fast_chat/model"
	"fast_chat/sse"
)

const (
	eventGroupCallStarted = "group_call_started"
	eventGroupCallUpdated = "group_call_updated"
	eventGroupCallEnded   = "group_call_ended"

	// A freshly created call has no SFU room until the first client connects.
	// Reconcile must not mistake that window for a lost room.
	groupCallReconcileGrace = 2 * time.Minute
	// maxGroupCallDuration matches the hard limit of 1-1 calls.
	maxGroupCallDuration = 4 * time.Hour
)

type groupCallStartedEvent struct {
	Call          GroupCallView `json:"call"`
	CardMessageID string        `json:"cardMessageId"`
}

// HandleLiveKitWebhook applies a verified SFU event. It is idempotent by
// construction: participant counts are recomputed from LiveKit, and ending an
// already-ended call keeps the first reason and instant.
func (s *Service) HandleLiveKitWebhook(ctx context.Context, event *livekit.WebhookEvent) error {
	if event == nil || event.GetRoom().GetName() == "" {
		return nil
	}

	call, ok := s.store.GetGroupCallByRoom(ctx, event.GetRoom().GetName())
	if !ok {
		return nil
	}
	// The room name is per chat and is reused by the next call. A delayed
	// webhook from the previous room must not touch the new active call.
	if created := event.GetRoom().GetCreationTime(); created > 0 &&
		time.Unix(created, 0).Before(call.StartedAt.Add(-5*time.Second)) {

		return nil
	}

	switch event.GetEvent() {
	case "participant_joined", "participant_left":
		s.groupCallParticipantsChanged(ctx, call)
	case "room_finished":
		s.finishGroupCall(ctx, call, "empty")
	}

	return nil
}

func (s *Service) groupCallParticipantsChanged(ctx context.Context, call *model.GroupCall) {
	if s.livekit == nil || s.cfg == nil || !s.cfg.LiveKit.Enabled {
		return
	}

	chat, ok := s.store.GetChat(ctx, call.ChatID)
	if !ok {
		return
	}
	participants, err := s.groupCallLiveParticipants(ctx, chat, call.Room)
	if err != nil {
		log().Warn("failed to read livekit participants after a webhook", "room", call.Room, "err", err)
		return
	}

	if err := s.store.SetGroupCallPeak(ctx, call.ID, len(participants)); err != nil {
		log().Warn("failed to update group call peak", "call", call.ID, "err", err)
	}

	updated, ok := s.store.GetGroupCall(ctx, call.ID)
	if !ok {
		return
	}

	view := groupCallView(updated)
	view.ParticipantCount = len(participants)
	view.RekeyBy = groupCallRekeyBy(participants, call.StartedBy)
	s.broadcastGroupCall(ctx, updated.ChatID, eventGroupCallUpdated, view)
}

// finishGroupCall ends a call and tells the members. A call that is already
// ended is left untouched, so a duplicate webhook cannot rewrite the reason.
func (s *Service) finishGroupCall(ctx context.Context, call *model.GroupCall, reason string) {
	if call.Status == model.GroupCallStatusEnded {
		return
	}

	ended, ok := s.store.EndGroupCall(ctx, call.ID, reason, time.Now().UTC())
	if !ok {
		return
	}
	if reason == "chat_deleted" {
		if err := s.store.DeleteGroupCallKeys(ctx, ended.ID); err != nil {
			log().Warn("failed to drop group call keys", "call", ended.ID, "err", err)
		}
	}

	// A locally ended call must stop the SFU too: otherwise the room keeps
	// its participants and the next call inherits them under the same name.
	// A room_finished webhook means LiveKit has already closed it.
	if reason != "empty" && s.livekit != nil && s.cfg != nil && s.cfg.LiveKit.Enabled {
		if err := s.livekit.CloseRoom(ctx, ended.Room); err != nil {
			log().Warn("failed to close the group call room", "room", ended.Room, "err", err)
		}
	}

	view := groupCallView(ended)
	log().Info("group call ended", "call", ended.ID, "reason", reason)
	s.broadcastGroupCall(ctx, ended.ChatID, eventGroupCallEnded, view)
}

// notifyGroupCallStarted broadcasts a new call and pushes the members who are
// not looking at the app. The starter is skipped: their own screen is already
// in the call.
func (s *Service) notifyGroupCallStarted(ctx context.Context, chat *model.Chat, call *model.GroupCall, card *model.Message, view *GroupCallView) {
	started := groupCallStartedEvent{Call: *view, CardMessageID: card.ID}
	card.GroupCall = view

	for _, memberID := range chat.Members {
		// The card arrives through the normal message stream, so an open
		// chat renders it without waiting for the next sync.
		s.sendEvent(memberID, sse.Event{Event: eventNewMessage, Data: card})
		s.sendEvent(memberID, sse.Event{Event: eventGroupCallStarted, Data: started})
	}

	s.pushGroupCallStarted(ctx, chat, call, card)
}

func (s *Service) pushGroupCallStarted(ctx context.Context, chat *model.Chat, call *model.GroupCall, card *model.Message) {
	if s.push == nil {
		return
	}

	fromNick, _ := s.displayNameOf(ctx, call.StartedBy)

	// The body is left to the service worker: it is the only place that
	// knows the language of the device, and a hardcoded English sentence
	// would reach every locale.
	raw, err := json.Marshal(PushPayload{
		Title: fromNick,
		Tag:   "group-call-" + call.ID,
		Data: PushPayloadData{
			ChatID:    chat.ID,
			MessageID: card.ID,
			CallID:    call.ID,
			CallKind:  pushCallKindGroup,
			ChatName:  chat.Name,
			FromID:    call.StartedBy,
			FromNick:  fromNick,
		},
	})
	if err != nil {
		return
	}

	for _, memberID := range chat.Members {
		if memberID == call.StartedBy {
			continue
		}

		subs := s.offlinePushSubscriptions(ctx, memberID)
		if len(subs) > 0 {
			sendPushBounded(s.push, raw, subs)
		}
	}
}

func (s *Service) broadcastGroupCall(ctx context.Context, chatID, event string, data any) {
	chat, ok := s.store.GetChat(ctx, chatID)
	if !ok {
		return
	}

	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: event, Data: data})
	}
}

// RunGroupCallReconcile ends calls that LiveKit no longer knows about, calls
// older than the hard limit, and calls whose chat disappeared. Without it a
// lost webhook would leave "call in progress" forever.
func (s *Service) RunGroupCallReconcile(ctx context.Context, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	s.reconcileGroupCalls(ctx)

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.reconcileGroupCalls(ctx)
		}
	}
}

func (s *Service) reconcileGroupCalls(ctx context.Context) {
	calls, err := s.store.ActiveGroupCalls(ctx)
	if err != nil {
		log().Warn("group call reconcile failed to list calls", "err", err)
		return
	}

	now := time.Now().UTC()
	for i := range calls {
		call := &calls[i]

		if _, ok := s.store.GetChat(ctx, call.ChatID); !ok {
			s.finishGroupCall(ctx, call, "chat_deleted")
			continue
		}

		if now.Sub(call.StartedAt) > maxGroupCallDuration {
			s.finishGroupCall(ctx, call, "livekit_error")
			continue
		}

		// The room is created by the first client connection, not by the
		// join request; give that connection a grace window.
		if now.Sub(call.StartedAt) < groupCallReconcileGrace {
			continue
		}
		if s.livekit == nil || s.cfg == nil || !s.cfg.LiveKit.Enabled {
			continue
		}

		exists, err := s.livekit.RoomExists(ctx, call.Room)
		if err != nil {
			log().Warn("group call reconcile could not check the room", "room", call.Room, "err", err)
			continue
		}
		if !exists {
			s.finishGroupCall(ctx, call, "livekit_error")
			continue
		}

		chat, ok := s.store.GetChat(ctx, call.ChatID)
		if ok {
			s.pruneGroupCallParticipants(ctx, chat, call)
		}
	}
}

// pruneGroupCallParticipants removes identities that still hold a valid JWT
// after being removed from the chat. Best-effort: reconcile retries next tick.
func (s *Service) pruneGroupCallParticipants(ctx context.Context, chat *model.Chat, call *model.GroupCall) {
	if s.livekit == nil {
		return
	}
	participants, err := s.groupCallParticipants(ctx, call.Room)
	if err != nil {
		log().Warn("group call prune could not list participants", "room", call.Room, "err", err)
		return
	}

	members := make(map[string]struct{}, len(chat.Members))
	for _, memberID := range chat.Members {
		members[memberID] = struct{}{}
	}
	for _, participant := range participants {
		if _, ok := members[participant.Identity]; ok {
			continue
		}
		if err := s.livekit.RemoveParticipant(ctx, call.Room, participant.Identity); err != nil {
			log().Warn("failed to remove a non-member from the group call", "room", call.Room, "user", participant.Identity, "err", err)
		}
	}
}

// groupCallMembershipChanged tells the room that its audience changed. The
// rekey owner publishes a new version sealed only to the current members, so a
// removed member stops receiving envelopes. A no-op when no call is running.
func (s *Service) groupCallMembershipChanged(ctx context.Context, chatID string) {
	if s.livekit == nil || s.cfg == nil || !s.cfg.LiveKit.Enabled {
		return
	}

	call, ok := s.store.GetActiveGroupCall(ctx, chatID)
	if !ok {
		return
	}

	chat, ok := s.store.GetChat(ctx, chatID)
	if !ok {
		return
	}
	participants, err := s.groupCallLiveParticipants(ctx, chat, call.Room)
	if err != nil {
		log().Warn("failed to read participants after a membership change", "room", call.Room, "err", err)
		return
	}

	view := groupCallView(call)
	view.ParticipantCount = len(participants)
	view.RekeyBy = groupCallRekeyBy(participants, call.StartedBy)
	s.broadcastGroupCall(ctx, chatID, eventGroupCallUpdated, view)
}

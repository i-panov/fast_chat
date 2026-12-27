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
	StartedByName string        `json:"startedByName,omitempty"`
}

// HandleLiveKitWebhook applies a verified SFU event. It is idempotent by
// construction: participant counts are recomputed from LiveKit, and ending an
// already-ended call keeps the first reason and instant.
func (s *Service) HandleLiveKitWebhook(ctx context.Context, event *livekit.WebhookEvent) error {
	if event == nil || event.GetRoom().GetName() == "" {
		return nil
	}

	call, ok := s.repos.GroupCalls.GetGroupCallByRoom(ctx, event.GetRoom().GetName())
	if !ok {
		return nil
	}
	// A replica's room is hosted by its owner. Local SFU webhooks must not
	// end or mutate it.
	if s.groupCallIsReplica(call) {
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
		count, ok := s.groupCallParticipantsChanged(ctx, call)
		if ok && event.GetEvent() == "participant_left" && count == 0 {
			// Ending a call is destructive and the room name is reused, so a
			// delayed leave from the previous room must not trigger it. The
			// forgiving window above covers clock skew for stats only; a
			// destructive action requires the room to be created no earlier
			// than this call started. Without a creation time, trust the event
			// and keep the room_finished fallback.
			if created := event.GetRoom().GetCreationTime(); created > 0 &&
				time.Unix(created, 0).Before(call.StartedAt) {

				return nil
			}
			// Close the room before ending the row: the room name is reused by
			// the next call, and an idle room would collide with it.
			s.closeEmptyGroupCallRoom(ctx, call)
			s.finishGroupCall(ctx, call, "empty")
		}
	case "room_finished":
		s.finishGroupCall(ctx, call, "empty")
	}

	return nil
}

func (s *Service) groupCallParticipantsChanged(ctx context.Context, call *model.GroupCall) (int, bool) {
	if s.livekit == nil || s.cfg == nil || !s.cfg.LiveKit.Enabled {
		return 0, false
	}

	chat, err := s.repos.Chats.GetChatE(ctx, call.ChatID)
	if err != nil {
		log().Warn("failed to load chat after a group call webhook", "chatID", call.ChatID, "err", err)

		return 0, false
	}
	if chat == nil {
		return 0, false
	}
	participants, err := s.groupCallLiveParticipants(ctx, chat, call.Room)
	if err != nil {
		log().Warn("failed to read livekit participants after a webhook", "room", call.Room, "err", err)
		return 0, false
	}

	if err := s.repos.GroupCalls.SetGroupCallPeak(ctx, call.ID, len(participants)); err != nil {
		log().Warn("failed to update group call peak", "call", call.ID, "err", err)
	}

	updated, ok := s.repos.GroupCalls.GetGroupCall(ctx, call.ID)
	if !ok {
		return 0, true
	}

	for _, participant := range participants {
		s.clearGroupCallSeat(call.Room, participant.Identity)
	}
	view := groupCallView(updated)
	view.ParticipantCount = len(participants)
	view.ParticipantIDs = groupCallParticipantIDs(participants, "", true)
	view.RekeyBy = groupCallRekeyBy(participants, call.StartedBy)
	if err := s.repos.GroupCalls.UpdateGroupCallParticipants(ctx, updated.ID, view.ParticipantIDs, view.ParticipantCount); err != nil {
		log().Warn("failed to persist group call participants", "call", updated.ID, "err", err)
	}
	if err := s.repos.GroupCalls.SetGroupCallRekeyBy(ctx, updated.ID, view.RekeyBy); err != nil {
		log().Warn("failed to persist group call rekey owner", "call", updated.ID, "err", err)
	}
	s.broadcastGroupCall(ctx, updated.ChatID, eventGroupCallUpdated, view)

	return len(participants), true
}

// closeEmptyGroupCallRoom releases the reused room name before the call row is
// marked ended. A failure is only logged: the room_finished fallback still
// clears the call after LiveKit's departure timeout.
func (s *Service) closeEmptyGroupCallRoom(ctx context.Context, call *model.GroupCall) {
	if s.livekit == nil || s.cfg == nil || !s.cfg.LiveKit.Enabled {
		return
	}
	if err := s.livekit.CloseRoom(ctx, call.Room); err != nil {
		log().Warn("failed to close the empty group call room", "room", call.Room, "err", err)
	}
}

// finishGroupCall ends a call and tells the members. A call that is already
// ended is left untouched, so a duplicate webhook or a race with another
// reconciler cannot rewrite the reason or rebroadcast the end.
func (s *Service) finishGroupCall(ctx context.Context, call *model.GroupCall, reason string) {
	ended, changed, err := s.repos.GroupCalls.EndActiveGroupCall(ctx, call.ID, reason, time.Now().UTC())
	if err != nil {
		log().Warn("group call could not be ended", "call", call.ID, "reason", reason, "err", err)
		return
	}
	if !changed {
		return
	}
	if reason == "chat_deleted" {
		if err := s.repos.GroupCalls.DeleteGroupCallKeys(ctx, ended.ID); err != nil {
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
	startedByName := s.groupCallStarterName(ctx, call, card)
	started := groupCallStartedEvent{Call: *view, CardMessageID: card.ID, StartedByName: startedByName}
	card.GroupCall = view

	for _, memberID := range chat.Members {
		// The card arrives through the normal message stream, so an open
		// chat renders it without waiting for the next sync.
		s.sendEvent(memberID, sse.Event{Event: eventNewMessage, Data: card})
		s.sendEvent(memberID, sse.Event{Event: eventGroupCallStarted, Data: started})
	}

	s.pushGroupCallStarted(ctx, chat, call, card)
	s.federateGroupCallStarted(ctx, chat, card, view)
}

// groupCallStarterName prefers the local display name, then the name carried
// by the card (a remote starter has no local users row), then the raw id.
func (s *Service) groupCallStarterName(ctx context.Context, call *model.GroupCall, card *model.Message) string {
	if name, ok := s.displayNameOf(ctx, call.StartedBy); ok && name != "" {
		return name
	}
	if card != nil && card.FromNick != "" {
		return card.FromNick
	}

	return call.StartedBy
}

func (s *Service) pushGroupCallStarted(ctx context.Context, chat *model.Chat, call *model.GroupCall, card *model.Message) {
	if s.push == nil {
		return
	}

	fromNick := s.groupCallStarterName(ctx, call, card)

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
			sendPushBounded(ctx, s.push, raw, subs)
		}
	}
}

func (s *Service) broadcastGroupCall(ctx context.Context, chatID, event string, data any) {
	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		log().Warn("failed to load chat for group call broadcast", "chatID", chatID, "err", err)

		return
	}
	if chat == nil {
		return
	}

	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: event, Data: data})
	}
	switch view := data.(type) {
	case GroupCallView:
		s.federateGroupCallEvent(ctx, chat, event, &view)
	case *GroupCallView:
		if view != nil {
			s.federateGroupCallEvent(ctx, chat, event, view)
		}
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
	calls, err := s.repos.GroupCalls.ActiveGroupCalls(ctx)
	if err != nil {
		log().Warn("group call reconcile failed to list calls", "err", err)
		return
	}

	now := time.Now().UTC()
	for i := range calls {
		call := &calls[i]

		// The owner is responsible for its own SFU room, so a replica must
		// never inspect or close the local one. Only cleanup that does not
		// touch the SFU belongs here: a vanished chat means the row is
		// orphaned, and an overlong call means the owner never reported its
		// end.
		if s.groupCallIsReplica(call) {
			s.reconcileReplicaGroupCall(ctx, call, now)
			continue
		}

		chat, err := s.repos.Chats.GetChatE(ctx, call.ChatID)
		if err != nil {
			log().Warn("group call reconcile could not load chat", "callID", call.ID, "chatID", call.ChatID, "err", err)

			continue
		}
		if chat == nil {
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

		chat, err = s.repos.Chats.GetChatE(ctx, call.ChatID)
		if err != nil {
			log().Warn("group call reconcile could not reload chat", "callID", call.ID, "err", err)
		} else if chat != nil {
			s.pruneGroupCallParticipants(ctx, chat, call)
		}
	}
}

// reconcileReplicaGroupCall cleans up a call cached from another server. It
// never inspects the local SFU: the owner is responsible for the room. The
// changed flag from the store prevents a second reconciler from rebroadcasting
// an end that another goroutine already committed.
func (s *Service) reconcileReplicaGroupCall(ctx context.Context, call *model.GroupCall, now time.Time) {
	chat, err := s.repos.Chats.GetChatE(ctx, call.ChatID)
	if err != nil {
		log().Warn("replica group call reconcile could not load chat", "callID", call.ID, "err", err)

		return
	}
	if chat == nil {
		if err := s.repos.GroupCalls.DeleteFederatedGroupCall(ctx, call.ID); err != nil {
			log().Warn("stale group call replica could not be deleted", "call", call.ID, "err", err)
		}
		return
	}
	if now.Sub(call.StartedAt) <= maxGroupCallDuration {
		return
	}

	ended, changed, err := s.repos.GroupCalls.EndActiveGroupCall(ctx, call.ID, "replica_stale", now)
	if err != nil {
		log().Warn("stale group call replica could not be ended", "call", call.ID, "err", err)
		return
	}
	if !changed {
		return
	}
	s.broadcastGroupCall(ctx, ended.ChatID, eventGroupCallEnded, groupCallView(ended))
}

// pruneGroupCallParticipants removes identities that still hold a valid JWT
// after being removed from the chat. Best-effort: reconcile retries next tick.
func (s *Service) pruneGroupCallParticipants(ctx context.Context, chat *model.Chat, call *model.GroupCall) {
	if s.groupCallIsReplica(call) {
		return
	}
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
	call, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID)
	if !ok {
		return
	}
	// A replica has no local SFU state for the room. The owner's update will
	// carry the new snapshot; a local broadcast here would only add noise.
	if s.groupCallIsReplica(call) {
		return
	}
	if s.livekit == nil || s.cfg == nil || !s.cfg.LiveKit.Enabled {
		return
	}

	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		log().Warn("failed to load chat after a group call membership change", "chatID", chatID, "err", err)

		return
	}
	if chat == nil {
		return
	}
	participants, err := s.groupCallLiveParticipants(ctx, chat, call.Room)
	if err != nil {
		log().Warn("failed to read participants after a membership change", "room", call.Room, "err", err)
		return
	}

	view := groupCallView(call)
	view.ParticipantCount = len(participants)
	view.ParticipantIDs = groupCallParticipantIDs(participants, "", true)
	view.RekeyBy = groupCallRekeyBy(participants, call.StartedBy)
	if err := s.repos.GroupCalls.UpdateGroupCallParticipants(ctx, call.ID, view.ParticipantIDs, view.ParticipantCount); err != nil {
		log().Warn("failed to persist group call participants", "call", call.ID, "err", err)
	}
	if err := s.repos.GroupCalls.SetGroupCallRekeyBy(ctx, call.ID, view.RekeyBy); err != nil {
		log().Warn("failed to persist group call rekey owner", "call", call.ID, "err", err)
	}
	s.broadcastGroupCall(ctx, chatID, eventGroupCallUpdated, view)
}

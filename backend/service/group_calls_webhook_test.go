package service

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/livekit/protocol/livekit"

	"fast_chat/calls"
	"fast_chat/model"
)

func TestGroupCallWebhookIsIdempotent(t *testing.T) {
	s, admin, alice, bob, chatID := newGroupCallService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	join, err := s.JoinGroupCall(ctx, alice.ID, chatID)
	if err != nil {
		t.Fatal(err)
	}
	call, ok := s.store.GetActiveGroupCall(ctx, chatID)
	if !ok {
		t.Fatal("call is not active")
	}

	room := "chat:" + chatID
	admin.rooms[room] = []calls.LiveKitParticipant{
		{Identity: alice.ID, JoinedAt: time.Now().UTC()},
		{Identity: bob.ID, JoinedAt: time.Now().UTC()},
	}

	for range 2 {
		if err := s.HandleLiveKitWebhook(ctx, &livekit.WebhookEvent{
			Event: "participant_joined",
			Room:  &livekit.Room{Name: room},
		}); err != nil {
			t.Fatal(err)
		}
	}

	stored, ok := s.store.GetGroupCall(ctx, call.ID)
	if !ok || stored.PeakParticipants != 2 {
		t.Fatalf("call = %+v, %v", stored, ok)
	}

	joinedEvents := 0
	for _, event := range recorder.all() {
		if event.Event.Event == eventGroupCallUpdated {
			joinedEvents++
		}
	}
	if joinedEvents != 4 {
		t.Fatalf("updated events = %d, want one per member per webhook", joinedEvents)
	}

	finished := &livekit.WebhookEvent{Event: "room_finished", Room: &livekit.Room{Name: room}}
	if err := s.HandleLiveKitWebhook(ctx, finished); err != nil {
		t.Fatal(err)
	}
	// A retry of the same webhook must not rewrite the end state or emit a
	// second ended event.
	if err := s.HandleLiveKitWebhook(ctx, finished); err != nil {
		t.Fatal(err)
	}

	ended, ok := s.store.GetGroupCall(ctx, join.Call.ID)
	if !ok || ended.Status != model.GroupCallStatusEnded {
		t.Fatalf("ended call = %+v, %v", ended, ok)
	}

	endedEvents := 0
	for _, event := range recorder.all() {
		if event.Event.Event == eventGroupCallEnded {
			endedEvents++
		}
	}
	if endedEvents != 2 {
		t.Fatalf("ended events = %d, want one per member", endedEvents)
	}

	// Unknown rooms are ignored instead of failing the webhook.
	if err := s.HandleLiveKitWebhook(ctx, &livekit.WebhookEvent{
		Event: "participant_left",
		Room:  &livekit.Room{Name: "chat:unknown"},
	}); err != nil {
		t.Fatal(err)
	}
}

func TestReconcileEndsCallMissingInLiveKit(t *testing.T) {
	s, admin, alice, _, chatID := newGroupCallService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	call, ok := s.store.GetActiveGroupCall(ctx, chatID)
	if !ok {
		t.Fatal("call is not active")
	}

	// The grace window protects a call whose client has not connected yet.
	s.reconcileGroupCalls(ctx)
	if _, ok := s.store.GetActiveGroupCall(ctx, chatID); !ok {
		t.Fatal("a fresh call was ended during the connect grace window")
	}

	// Age the call past the grace; the fake admin has no room for it.
	if err := s.store.DB().Model(&model.GroupCall{}).Where("id = ?", call.ID).
		Update("started_at", time.Now().UTC().Add(-5*time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	s.reconcileGroupCalls(ctx)

	ended, ok := s.store.GetGroupCall(ctx, call.ID)
	if !ok || ended.Status != model.GroupCallStatusEnded || ended.EndReason != "livekit_error" {
		t.Fatalf("call after reconcile = %+v, %v", ended, ok)
	}

	// A room that still exists keeps the call alive.
	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	second, _ := s.store.GetActiveGroupCall(ctx, chatID)
	admin.rooms[second.Room] = []calls.LiveKitParticipant{{Identity: alice.ID}}
	if err := s.store.DB().Model(&model.GroupCall{}).Where("id = ?", second.ID).
		Update("started_at", time.Now().UTC().Add(-5*time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	s.reconcileGroupCalls(ctx)
	if active, ok := s.store.GetActiveGroupCall(ctx, chatID); !ok || active.ID != second.ID {
		t.Fatalf("call with a live room was ended: %+v, %v", active, ok)
	}
}

func TestReconcileEndsCallOlderThanLimit(t *testing.T) {
	s, admin, alice, _, chatID := newGroupCallService(t)
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	call, _ := s.store.GetActiveGroupCall(ctx, chatID)
	admin.rooms[call.Room] = []calls.LiveKitParticipant{{Identity: alice.ID}}

	if err := s.store.DB().Model(&model.GroupCall{}).Where("id = ?", call.ID).
		Update("started_at", time.Now().UTC().Add(-maxGroupCallDuration-time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	s.reconcileGroupCalls(ctx)

	ended, ok := s.store.GetGroupCall(ctx, call.ID)
	if !ok || ended.Status != model.GroupCallStatusEnded || ended.EndReason != "livekit_error" {
		t.Fatalf("call = %+v, %v", ended, ok)
	}
}

func TestGroupCallStartNotificationSkipsStarter(t *testing.T) {
	s, _, alice, bob, chatID := newGroupCallService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	push := &mockPushService{sent: make(chan []byte, 4)}
	s.push = push

	if _, err := s.store.AddPushSubscriptionForSession(ctx, bob.ID, "", "https://fcm.googleapis.com/fcm/send/xyz", "dGVzdA==", "aHVl"); err != nil {
		t.Fatal(err)
	}

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}

	select {
	case payload := <-push.sent:
		var body struct {
			Title string `json:"title"`
			Body  string `json:"body"`
			Data  struct {
				ChatID   string `json:"chatId"`
				CallID   string `json:"callId"`
				CallKind string `json:"callKind"`
				ChatName string `json:"chatName"`
				FromID   string `json:"fromId"`
			} `json:"data"`
		}
		if err := json.Unmarshal(payload, &body); err != nil {
			t.Fatal(err)
		}
		if body.Title != alice.Username {
			t.Fatalf("push title = %q, want %q", body.Title, alice.Username)
		}
		// The body is localized by the service worker, so the server must
		// leave it empty.
		if body.Body != "" {
			t.Fatalf("push body = %q, want empty", body.Body)
		}
		if body.Data.ChatID != chatID {
			t.Fatalf("push chat = %q", body.Data.ChatID)
		}
		if body.Data.CallID == "" || body.Data.CallKind != pushCallKindGroup || body.Data.FromID != alice.ID {
			t.Fatalf("push call data = %+v", body.Data)
		}
		if body.Data.ChatName != "team" {
			t.Fatalf("push chat name = %q, want team", body.Data.ChatName)
		}
	case <-time.After(time.Second):
		t.Fatal("no push for the offline member")
	}

	started := 0
	for _, event := range recorder.all() {
		if event.Event.Event == eventGroupCallStarted {
			started++
		}
	}
	if started != 2 {
		t.Fatalf("started events = %d, want one per member", started)
	}

	// A second join must not announce the call again.
	if _, err := s.JoinGroupCall(ctx, bob.ID, chatID); err != nil {
		t.Fatal(err)
	}
	started = 0
	for _, event := range recorder.all() {
		if event.Event.Event == eventGroupCallStarted {
			started++
		}
	}
	if started != 2 {
		t.Fatalf("a join re-announced the call: %d started events", started)
	}
}

func TestReconcileEndsCallOfDeletedChat(t *testing.T) {
	s, _, alice, _, chatID := newGroupCallService(t)
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	call, _ := s.store.GetActiveGroupCall(ctx, chatID)

	// Simulate a legacy orphan: the chat row is gone but the call is active.
	if err := s.store.DB().Where("id = ?", chatID).Delete(&model.Chat{}).Error; err != nil {
		t.Fatal(err)
	}
	s.reconcileGroupCalls(ctx)

	ended, ok := s.store.GetGroupCall(ctx, call.ID)
	if !ok || ended.Status != model.GroupCallStatusEnded || ended.EndReason != "chat_deleted" {
		t.Fatalf("call = %+v, %v", ended, ok)
	}
}

func TestGroupCallMembershipChangeBroadcastsNewRekeyOwner(t *testing.T) {
	s, admin, alice, bob, chatID := newGroupCallService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC()
	admin.rooms["chat:"+chatID] = []calls.LiveKitParticipant{
		{Identity: bob.ID, JoinedAt: now.Add(-time.Minute)},
		{Identity: alice.ID, JoinedAt: now},
	}
	recorder.events = nil
	s.groupCallMembershipChanged(ctx, chatID)

	updated := 0
	for _, event := range recorder.all() {
		if event.Event.Event != eventGroupCallUpdated {
			continue
		}
		updated++
		payload, ok := event.Event.Data.(GroupCallView)
		if !ok {
			t.Fatalf("payload type = %T", event.Event.Data)
		}
		if payload.RekeyBy != bob.ID || payload.ParticipantCount != 2 {
			t.Fatalf("view = %+v", payload)
		}
	}
	if updated != 2 {
		t.Fatalf("updated events = %d, want one per member", updated)
	}
}

func TestGroupCallWebhookIgnoresOldRoomInstance(t *testing.T) {
	s, admin, alice, _, chatID := newGroupCallService(t)
	ctx := context.Background()

	first, _, err := s.store.CreateGroupCall(ctx, chatID, alice.ID, "call-1", "msg-1")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := s.store.EndGroupCall(ctx, first.ID, "empty", time.Now().UTC()); !ok {
		t.Fatal("end failed")
	}
	second, _, err := s.store.CreateGroupCall(ctx, chatID, alice.ID, "call-2", "msg-2")
	if err != nil {
		t.Fatal(err)
	}
	room := second.Room
	admin.rooms[room] = []calls.LiveKitParticipant{{Identity: alice.ID}}

	// A delayed webhook from the previous room has a creation time before
	// the new call started; it must not update the new call.
	old := s.HandleLiveKitWebhook(ctx, &livekit.WebhookEvent{
		Event: "participant_joined",
		Room: &livekit.Room{
			Name:         room,
			CreationTime: second.StartedAt.Add(-time.Hour).Unix(),
		},
	})
	if old != nil {
		t.Fatal(old)
	}
	stored, _ := s.store.GetGroupCall(ctx, second.ID)
	if stored.PeakParticipants != 0 {
		t.Fatalf("old room event updated the new call: peak=%d", stored.PeakParticipants)
	}

	// A webhook from the current room instance is applied.
	if err := s.HandleLiveKitWebhook(ctx, &livekit.WebhookEvent{
		Event: "participant_joined",
		Room: &livekit.Room{
			Name:         room,
			CreationTime: second.StartedAt.Add(time.Second).Unix(),
		},
	}); err != nil {
		t.Fatal(err)
	}
	stored, _ = s.store.GetGroupCall(ctx, second.ID)
	if stored.PeakParticipants != 1 {
		t.Fatalf("current room event peak = %d, want 1", stored.PeakParticipants)
	}
}

func TestFinishGroupCallClosesTheRoom(t *testing.T) {
	s, admin, alice, _, chatID := newGroupCallService(t)
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	call, _ := s.store.GetActiveGroupCall(ctx, chatID)
	s.finishGroupCall(ctx, call, "livekit_error")

	if len(admin.closed) != 1 || admin.closed[0] != call.Room {
		t.Fatalf("closed rooms = %v, want %q", admin.closed, call.Room)
	}
}

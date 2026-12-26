package service

import (
	"context"
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/livekit/protocol/livekit"

	"fast_chat/calls"
	"fast_chat/config"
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
	call, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID)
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

	stored, ok := s.repos.GroupCalls.GetGroupCall(ctx, call.ID)
	if !ok || stored.PeakParticipants != 2 {
		t.Fatalf("call = %+v, %v", stored, ok)
	}
	if !slices.Equal(stored.ParticipantIDs, []string{alice.ID, bob.ID}) {
		t.Fatalf("stored participants = %v, want the SFU snapshot", stored.ParticipantIDs)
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

	ended, ok := s.repos.GroupCalls.GetGroupCall(ctx, join.Call.ID)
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
	call, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID)
	if !ok {
		t.Fatal("call is not active")
	}

	// The grace window protects a call whose client has not connected yet.
	s.reconcileGroupCalls(ctx)
	if _, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID); !ok {
		t.Fatal("a fresh call was ended during the connect grace window")
	}

	// Age the call past the grace; the fake admin has no room for it.
	if err := s.testDB().Model(&model.GroupCall{}).Where("id = ?", call.ID).
		Update("started_at", time.Now().UTC().Add(-5*time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	s.reconcileGroupCalls(ctx)

	ended, ok := s.repos.GroupCalls.GetGroupCall(ctx, call.ID)
	if !ok || ended.Status != model.GroupCallStatusEnded || ended.EndReason != "livekit_error" {
		t.Fatalf("call after reconcile = %+v, %v", ended, ok)
	}

	// A room that still exists keeps the call alive.
	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	second, _ := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID)
	admin.rooms[second.Room] = []calls.LiveKitParticipant{{Identity: alice.ID}}
	if err := s.testDB().Model(&model.GroupCall{}).Where("id = ?", second.ID).
		Update("started_at", time.Now().UTC().Add(-5*time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	s.reconcileGroupCalls(ctx)
	if active, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID); !ok || active.ID != second.ID {
		t.Fatalf("call with a live room was ended: %+v, %v", active, ok)
	}
}

func TestReconcileEndsCallOlderThanLimit(t *testing.T) {
	s, admin, alice, _, chatID := newGroupCallService(t)
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	call, _ := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID)
	admin.rooms[call.Room] = []calls.LiveKitParticipant{{Identity: alice.ID}}

	if err := s.testDB().Model(&model.GroupCall{}).Where("id = ?", call.ID).
		Update("started_at", time.Now().UTC().Add(-maxGroupCallDuration-time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	s.reconcileGroupCalls(ctx)

	ended, ok := s.repos.GroupCalls.GetGroupCall(ctx, call.ID)
	if !ok || ended.Status != model.GroupCallStatusEnded || ended.EndReason != "livekit_error" {
		t.Fatalf("call = %+v, %v", ended, ok)
	}
}

func TestGroupCallStartNotificationSkipsStarter(t *testing.T) {
	s, _, alice, bob, chatID := newGroupCallService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	if err := s.repos.Users.UpdateUserDisplayName(ctx, alice.ID, "Alice Doe"); err != nil {
		t.Fatal(err)
	}

	push := &mockPushService{sent: make(chan []byte, 4)}
	s.push = push

	if _, err := s.repos.Push.AddPushSubscriptionForSession(ctx, bob.ID, "", "https://fcm.googleapis.com/fcm/send/xyz", "dGVzdA==", "aHVl"); err != nil {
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
		if body.Title != "Alice Doe" {
			t.Fatalf("push title = %q, want the display name", body.Title)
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
	call, _ := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID)

	// Simulate a legacy orphan: the chat row is gone but the call is active.
	if err := s.testDB().Where("id = ?", chatID).Delete(&model.Chat{}).Error; err != nil {
		t.Fatal(err)
	}
	s.reconcileGroupCalls(ctx)

	ended, ok := s.repos.GroupCalls.GetGroupCall(ctx, call.ID)
	if !ok || ended.Status != model.GroupCallStatusEnded || ended.EndReason != "chat_deleted" {
		t.Fatalf("call = %+v, %v", ended, ok)
	}
}

func newReplicaCallWebhookService(t *testing.T) (*Service, *fakeLiveKitAdmin, *model.Chat, *model.GroupCall) {
	t.Helper()

	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	admin := &fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}}
	s.SetLiveKitAdmin(admin)

	started := time.Now().UTC().Add(-5 * time.Minute)
	chat := &model.Chat{
		ID: "chat-replica", Type: chatTypeGroup, Name: "team",
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.repos.Chats.CreateRemoteChat(context.Background(), chat); err != nil {
		t.Fatal(err)
	}
	call := &model.GroupCall{
		ID: "call-replica", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"bob:remote.test"},
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(context.Background(), call); err != nil {
		t.Fatal(err)
	}

	return s, admin, chat, call
}

func TestReconcileSkipsReplicaCall(t *testing.T) {
	s, admin, _, replica := newReplicaCallWebhookService(t)
	recorder := &eventRecorder{}
	s.events = recorder

	s.reconcileGroupCalls(context.Background())

	call, ok := s.repos.GroupCalls.GetGroupCall(context.Background(), replica.ID)
	if !ok || call.Status != model.GroupCallStatusActive {
		t.Fatalf("replica call = %+v", call)
	}
	if admin.roomExistsChecks != 0 || admin.participantReads != 0 {
		t.Fatalf("SFU calls = roomExists:%d participants:%d, want none",
			admin.roomExistsChecks, admin.participantReads)
	}
	if len(admin.closed) != 0 || len(admin.removed) != 0 {
		t.Fatalf("SFU mutations = closed:%v removed:%v, want none", admin.closed, admin.removed)
	}
	for _, event := range recorder.all() {
		if event.Event.Event == eventGroupCallEnded {
			t.Fatal("a replica produced group_call_ended")
		}
	}
}

func TestReconcileEndsStaleReplicaCall(t *testing.T) {
	s, admin, chat, replica := newReplicaCallWebhookService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	if err := s.testDB().Model(&model.GroupCall{}).Where("id = ?", replica.ID).
		Update("started_at", time.Now().UTC().Add(-maxGroupCallDuration-time.Minute)).Error; err != nil {
		t.Fatal(err)
	}

	s.reconcileGroupCalls(ctx)

	call, ok := s.repos.GroupCalls.GetGroupCall(ctx, replica.ID)
	if !ok || call.Status != model.GroupCallStatusEnded || call.EndReason != "replica_stale" {
		t.Fatalf("replica call = %+v", call)
	}
	if admin.roomExistsChecks != 0 || admin.participantReads != 0 {
		t.Fatalf("SFU calls = roomExists:%d participants:%d, want none",
			admin.roomExistsChecks, admin.participantReads)
	}
	if len(admin.closed) != 0 || len(admin.removed) != 0 {
		t.Fatalf("SFU mutations = closed:%v removed:%v, want none", admin.closed, admin.removed)
	}

	ended := 0
	for _, event := range recorder.all() {
		if event.Event.Event != eventGroupCallEnded {
			continue
		}
		ended++
		view, ok := event.Event.Data.(GroupCallView)
		if !ok {
			t.Fatalf("ended payload type = %T", event.Event.Data)
		}
		if view.Status != model.GroupCallStatusEnded || view.EndReason != "replica_stale" || view.ChatID != chat.ID {
			t.Fatalf("ended payload = %+v", view)
		}
	}
	if ended != len(chat.Members) {
		t.Fatalf("ended events = %d, want one per member", ended)
	}
}

func TestReconcileDeletesReplicaCallOfDeletedChat(t *testing.T) {
	s, admin, chat, replica := newReplicaCallWebhookService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	if err := s.testDB().Create(&model.GroupCallKey{
		CallID: replica.ID, Version: 1, Envelopes: "[]",
		CreatedBy: "bob:remote.test", CreatedAt: time.Now().UTC(),
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := s.testDB().Where("id = ?", chat.ID).Delete(&model.Chat{}).Error; err != nil {
		t.Fatal(err)
	}

	s.reconcileGroupCalls(ctx)

	if _, ok := s.repos.GroupCalls.GetGroupCall(ctx, replica.ID); ok {
		t.Fatal("the replica survived deletion of its chat")
	}
	var keys int64
	if err := s.testDB().Model(&model.GroupCallKey{}).
		Where("call_id = ?", replica.ID).Count(&keys).Error; err != nil {
		t.Fatal(err)
	}
	if keys != 0 {
		t.Fatalf("keys = %d, want none", keys)
	}
	if admin.roomExistsChecks != 0 || admin.participantReads != 0 {
		t.Fatalf("SFU calls = roomExists:%d participants:%d, want none",
			admin.roomExistsChecks, admin.participantReads)
	}
	for _, event := range recorder.all() {
		if event.Event.Event == eventGroupCallEnded {
			t.Fatal("deleting a replica produced group_call_ended")
		}
	}
}

func TestReconcileReplicaEndDoesNotRebroadcastAlreadyEndedCall(t *testing.T) {
	s, admin, _, replica := newReplicaCallWebhookService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	now := time.Now().UTC()

	// Reconcile listed the active row just before another goroutine ended it.
	stale := *replica
	stale.StartedAt = now.Add(-maxGroupCallDuration - time.Minute)
	ended, changed, err := s.repos.GroupCalls.EndActiveGroupCall(ctx, replica.ID, "empty", now)
	if err != nil || !changed || ended.Status != model.GroupCallStatusEnded {
		t.Fatalf("setup end = %+v, changed = %v, err = %v", ended, changed, err)
	}

	s.reconcileReplicaGroupCall(ctx, &stale, now)

	if events := countRecordedEvents(recorder, eventGroupCallEnded); events != 0 {
		t.Fatalf("ended events = %d, want none after another goroutine ended the call", events)
	}
	if admin.roomExistsChecks != 0 || admin.participantReads != 0 {
		t.Fatalf("SFU reads = roomExists:%d participants:%d, want none",
			admin.roomExistsChecks, admin.participantReads)
	}
	if len(admin.closed) != 0 || len(admin.removed) != 0 {
		t.Fatalf("SFU mutations = closed:%v removed:%v, want none", admin.closed, admin.removed)
	}
}

func TestWebhookIgnoresReplicaCall(t *testing.T) {
	s, admin, _, replica := newReplicaCallWebhookService(t)
	recorder := &eventRecorder{}
	s.events = recorder

	if err := s.HandleLiveKitWebhook(context.Background(), &livekit.WebhookEvent{
		Event: "room_finished",
		Room:  &livekit.Room{Name: replica.Room},
	}); err != nil {
		t.Fatal(err)
	}

	call, ok := s.repos.GroupCalls.GetGroupCall(context.Background(), replica.ID)
	if !ok || call.Status != model.GroupCallStatusActive {
		t.Fatalf("replica call = %+v", call)
	}
	if len(admin.closed) != 0 {
		t.Fatalf("closed rooms = %v, want none", admin.closed)
	}
	for _, event := range recorder.all() {
		if event.Event.Event == eventGroupCallEnded {
			t.Fatal("a replica webhook produced group_call_ended")
		}
	}
}

func TestPruneSkipsReplicaCall(t *testing.T) {
	s, admin, chat, replica := newReplicaCallWebhookService(t)
	admin.rooms[replica.Room] = []calls.LiveKitParticipant{{Identity: "mallory:remote.test"}}

	s.pruneGroupCallParticipants(context.Background(), chat, replica)

	if admin.participantReads != 0 {
		t.Fatalf("participants read %d times, want none", admin.participantReads)
	}
	if len(admin.removed) != 0 {
		t.Fatalf("removed = %v, want none", admin.removed)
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
	call, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID)
	if !ok {
		t.Fatal("call is not active")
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

	stored, ok := s.repos.GroupCalls.GetGroupCall(ctx, call.ID)
	if !ok || !slices.Equal(stored.ParticipantIDs, []string{bob.ID, alice.ID}) {
		t.Fatalf("stored participants = %+v, want the SFU snapshot", stored)
	}
}

func TestGroupCallWebhookIgnoresOldRoomInstance(t *testing.T) {
	s, admin, alice, _, chatID := newGroupCallService(t)
	ctx := context.Background()

	first, _, err := s.repos.GroupCalls.CreateGroupCall(ctx, chatID, alice.ID, "call-1", "msg-1")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := s.repos.GroupCalls.EndGroupCall(ctx, first.ID, "empty", time.Now().UTC()); !ok {
		t.Fatal("end failed")
	}
	second, _, err := s.repos.GroupCalls.CreateGroupCall(ctx, chatID, alice.ID, "call-2", "msg-2")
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
	stored, _ := s.repos.GroupCalls.GetGroupCall(ctx, second.ID)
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
	stored, _ = s.repos.GroupCalls.GetGroupCall(ctx, second.ID)
	if stored.PeakParticipants != 1 {
		t.Fatalf("current room event peak = %d, want 1", stored.PeakParticipants)
	}
}

func TestGroupCallStartedEventCarriesStarterName(t *testing.T) {
	s, _, alice, _, chatID := newGroupCallService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	if err := s.repos.Users.UpdateUserDisplayName(ctx, alice.ID, "Alice Doe"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}

	for _, event := range recorder.all() {
		if event.Event.Event != eventGroupCallStarted {
			continue
		}
		payload, ok := event.Event.Data.(groupCallStartedEvent)
		if !ok {
			t.Fatalf("payload type = %T", event.Event.Data)
		}
		if payload.StartedByName != "Alice Doe" {
			t.Fatalf("startedByName = %q, want the display name", payload.StartedByName)
		}
		return
	}
	t.Fatal("group_call_started was not sent")
}

func TestFinishGroupCallClosesTheRoom(t *testing.T) {
	s, admin, alice, _, chatID := newGroupCallService(t)
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	call, _ := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID)
	s.finishGroupCall(ctx, call, "livekit_error")

	if len(admin.closed) != 1 || admin.closed[0] != call.Room {
		t.Fatalf("closed rooms = %v, want %q", admin.closed, call.Room)
	}
}

func TestFinishGroupCallDoesNotBroadcastWhenAlreadyEnded(t *testing.T) {
	s, admin, alice, _, chatID := newGroupCallService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	call, _ := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID)

	// Another goroutine ends the call after this caller loaded the active row.
	if _, changed, err := s.repos.GroupCalls.EndActiveGroupCall(ctx, call.ID, "empty", time.Now().UTC()); err != nil || !changed {
		t.Fatalf("setup end changed = %v, err = %v", changed, err)
	}

	s.finishGroupCall(ctx, call, "livekit_error")

	if events := countRecordedEvents(recorder, eventGroupCallEnded); events != 0 {
		t.Fatalf("ended events = %d, want none for a call ended by another goroutine", events)
	}
	if len(admin.closed) != 0 {
		t.Fatalf("closed rooms = %v, want none", admin.closed)
	}
}

func TestLastParticipantLeavingEndsGroupCall(t *testing.T) {
	s, admin, alice, bob, chatID := newGroupCallService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	call, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID)
	if !ok {
		t.Fatal("call is not active")
	}
	room := call.Room
	admin.rooms[room] = []calls.LiveKitParticipant{
		{Identity: alice.ID},
		{Identity: bob.ID},
	}

	// One of two leaves: the call must stay active.
	admin.rooms[room] = []calls.LiveKitParticipant{{Identity: alice.ID}}
	if err := s.HandleLiveKitWebhook(ctx, &livekit.WebhookEvent{
		Event: "participant_left",
		Room:  &livekit.Room{Name: room},
	}); err != nil {
		t.Fatal(err)
	}
	if _, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID); !ok {
		t.Fatal("call ended while one participant was still connected")
	}
	if len(admin.closed) != 0 {
		t.Fatalf("room closed with a participant still connected: %v", admin.closed)
	}

	// The last participant leaves: end immediately and release the room name.
	delete(admin.rooms, room)
	if err := s.HandleLiveKitWebhook(ctx, &livekit.WebhookEvent{
		Event: "participant_left",
		Room:  &livekit.Room{Name: room},
	}); err != nil {
		t.Fatal(err)
	}
	ended, ok := s.repos.GroupCalls.GetGroupCall(ctx, call.ID)
	if !ok || ended.Status != model.GroupCallStatusEnded || ended.EndReason != "empty" {
		t.Fatalf("call = %+v, %v", ended, ok)
	}
	if !slices.Contains(admin.closed, room) {
		t.Fatalf("room %q was not closed: %v", room, admin.closed)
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
}

func TestParticipantLeftKeepsCallWhenLiveKitIsUnavailable(t *testing.T) {
	s, admin, alice, _, chatID := newGroupCallService(t)
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	call, _ := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID)
	admin.err = errLiveKitDown

	if err := s.HandleLiveKitWebhook(ctx, &livekit.WebhookEvent{
		Event: "participant_left",
		Room:  &livekit.Room{Name: call.Room},
	}); err != nil {
		t.Fatal(err)
	}
	if active, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID); !ok || active.ID != call.ID {
		t.Fatalf("call was ended after a LiveKit read error: %+v, %v", active, ok)
	}
	if len(admin.closed) != 0 {
		t.Fatalf("room closed after a LiveKit read error: %v", admin.closed)
	}
}

func TestStaleParticipantLeftDoesNotEndNewCall(t *testing.T) {
	s, admin, alice, _, chatID := newGroupCallService(t)
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	call, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID)
	if !ok {
		t.Fatal("call is not active")
	}
	// The previous room of the same chat was created shortly before this
	// call started: inside the forgiving stats window, but not this room.
	admin.rooms[call.Room] = nil
	if err := s.HandleLiveKitWebhook(ctx, &livekit.WebhookEvent{
		Event: "participant_left",
		Room: &livekit.Room{
			Name:         call.Room,
			CreationTime: call.StartedAt.Add(-2 * time.Second).Unix(),
		},
	}); err != nil {
		t.Fatal(err)
	}

	if active, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID); !ok || active.ID != call.ID {
		t.Fatalf("stale participant_left ended the active call: %+v, %v", active, ok)
	}
	if len(admin.closed) != 0 {
		t.Fatalf("stale participant_left closed the room: %v", admin.closed)
	}
}

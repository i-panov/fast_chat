package service

import (
	"context"
	"encoding/json"
	"slices"
	"testing"
	"time"

	"fast_chat/model"
)

func TestApplyFederatedStartedEventStoresCardAndNotifies(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	push := &mockPushService{sent: make(chan []byte, 2)}
	s.push = push
	ctx := context.Background()
	started := time.Now().UTC().Add(-10 * time.Second)

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.repos.Push.AddPushSubscriptionForSession(
		ctx, alice.ID, "", "https://fcm.googleapis.com/fcm/send/xyz", "dGVzdA==", "aHVl"); err != nil {
		t.Fatal(err)
	}

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{alice.ID, "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	card := &model.Message{
		ID: "card-1", ChatID: chat.ID, FromID: "bob:remote.test", FromNick: "Bob",
		Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
	}
	event := &FederatedGroupCallEvent{
		Type: "started",
		Call: GroupCallView{
			ID: "call-1", ChatID: chat.ID, Room: "chat:" + chat.ID,
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive, PeakParticipants: 1,
			ParticipantIDs: []string{"bob:remote.test"},
			RekeyBy:        "bob:remote.test",
		},
		Card: card, StartedByName: "Bob",
	}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", event); err != nil {
		t.Fatal(err)
	}
	// The retry carries a stale snapshot; it must not overwrite the stored one.
	retry := *event
	retry.Call.ParticipantIDs = []string{"bob:remote.test", alice.ID}
	retry.Call.PeakParticipants = 9
	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &retry); err != nil {
		t.Fatal(err)
	}

	if _, err := s.repos.Messages.GetMessage(ctx, chat.ID, "card-1"); err != nil {
		t.Fatalf("card missing: %v", err)
	}
	call, ok := s.repos.GroupCalls.GetGroupCall(ctx, "call-1")
	if !ok || call.PeakParticipants != 1 || !slices.Equal(call.ParticipantIDs, []string{"bob:remote.test"}) ||
		call.RekeyBy != "bob:remote.test" {

		t.Fatalf("a repeated start overwrote the snapshot: %+v", call)
	}
	var cards int64
	if err := s.testDB().Model(&model.Message{}).
		Where("chat_id = ? AND call_id = ? AND kind = ?", chat.ID, "call-1", model.MessageKindGroupCall).
		Count(&cards).Error; err != nil {
		t.Fatal(err)
	}
	if cards != 1 {
		t.Fatalf("stored cards = %d, want one", cards)
	}

	assertFederatedStartedNotifications(t, recorder, chat.Members, "Bob", "card-1", "bob:remote.test")

	select {
	case <-push.sent:
	case <-time.After(time.Second):
		t.Fatal("no push for the offline member")
	}
	select {
	case <-push.sent:
		t.Fatal("a repeated start pushed twice")
	case <-time.After(100 * time.Millisecond):
	}
}

func TestApplyFederatedStartedAnnouncesJoinCachedCall(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	ctx := context.Background()
	started := time.Now().UTC().Add(-10 * time.Second)

	view := GroupCallView{
		ID: "call-1", ChatID: chatID, Room: liveKitRoom(chatID),
		StartedBy: "alice:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, ParticipantIDs: []string{"alice:remote.test"},
		RekeyBy: "alice:remote.test",
	}
	response, err := json.Marshal(GroupCallJoin{
		Call: view, Token: "jwt", LiveKitURL: "wss://livekit.remote.test",
	})
	if err != nil {
		t.Fatal(err)
	}
	fed.responseBody = response
	if _, err := s.JoinGroupCall(ctx, "bob:localhost:8080", chatID); err != nil {
		t.Fatal(err)
	}
	if cached, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID); !ok || cached.StartAnnounced {
		t.Fatalf("join cache = %+v, want an unannounced replica", cached)
	}
	if _, err := s.repos.Push.AddPushSubscriptionForSession(
		ctx, "bob:localhost:8080", "", "https://fcm.googleapis.com/fcm/send/xyz", "dGVzdA==", "aHVl"); err != nil {
		t.Fatal(err)
	}

	recorder := &eventRecorder{}
	s.events = recorder
	push := &mockPushService{sent: make(chan []byte, 2)}
	s.push = push

	card := &model.Message{
		ID: "card-1", ChatID: chatID, FromID: "alice:remote.test", FromNick: "Alice",
		Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
	}
	event := &FederatedGroupCallEvent{
		Type: "started", Call: view, Card: card, StartedByName: "Alice",
	}
	for range 2 {
		if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", event); err != nil {
			t.Fatal(err)
		}
	}

	stored, ok := s.repos.GroupCalls.GetGroupCall(ctx, "call-1")
	if !ok || !stored.StartAnnounced {
		t.Fatalf("stored call = %+v, want start announced", stored)
	}
	assertFederatedStartedNotifications(t, recorder, []string{"alice:remote.test", "bob:localhost:8080"}, "Alice", "card-1", "alice:remote.test")

	select {
	case <-push.sent:
	case <-time.After(time.Second):
		t.Fatal("no push for the pre-created replica call")
	}
	select {
	case <-push.sent:
		t.Fatal("a duplicate started pushed twice")
	case <-time.After(100 * time.Millisecond):
	}
}

func TestApplyFederatedStartedAnnouncesCatchupRow(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC().Add(-10 * time.Second)
	members := []string{"alice:localhost:8080", "bob:remote.test"}

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup, Members: members,
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	view := GroupCallView{
		ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, ParticipantIDs: []string{"bob:remote.test"},
		RekeyBy: "bob:remote.test",
	}
	if !s.applyFederatedChatGroupCall(ctx, "remote.test", chat, &view) {
		t.Fatal("catch-up row was not applied")
	}
	recorder.events = nil

	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "started", Call: view,
		Card: &model.Message{
			ID: "card-1", ChatID: chat.ID, FromID: "bob:remote.test", FromNick: "Bob",
			Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
		},
	}); err != nil {
		t.Fatal(err)
	}

	assertFederatedStartedNotifications(t, recorder, members, "Bob", "card-1", "bob:remote.test")
}

func TestApplyFederatedStartedEndedCallDoesNotAnnounce(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Minute)
	endedAt := time.Now().UTC()

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: started, EndedAt: &endedAt,
		Status: model.GroupCallStatusEnded, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "started",
		Call: GroupCallView{
			ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive,
		},
		Card: &model.Message{
			ID: "card-1", ChatID: chat.ID, FromID: "bob:remote.test", FromNick: "Bob",
			Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
		},
	}); err != nil {
		t.Fatal(err)
	}

	stored, ok := s.repos.GroupCalls.GetGroupCall(ctx, "call-1")
	if !ok || stored.Status != model.GroupCallStatusEnded || stored.StartAnnounced {
		t.Fatalf("stored call = %+v, want an ended unannounced call", stored)
	}
	if events := recorder.all(); len(events) != 0 {
		t.Fatalf("events = %+v, want none", events)
	}
	if _, err := s.repos.Messages.GetMessage(ctx, chat.ID, "card-1"); err == nil {
		t.Fatal("an ended call created a card")
	}
}

func TestApplyFederatedStaleStartedUsesUpdated(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	push := &mockPushService{sent: make(chan []byte, 1)}
	s.push = push
	ctx := context.Background()
	started := time.Now().UTC().Add(-10 * time.Minute)

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if _, err := s.repos.Push.AddPushSubscriptionForSession(
		ctx, "alice:localhost:8080", "", "https://fcm.googleapis.com/fcm/send/xyz", "dGVzdA==", "aHVl"); err != nil {
		t.Fatal(err)
	}
	card := &model.Message{
		ID: "card-1", ChatID: chat.ID, FromID: "bob:remote.test", FromNick: "Bob",
		Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
	}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "started",
		Call: GroupCallView{
			ID: "call-1", ChatID: chat.ID, Room: "chat:" + chat.ID,
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive, ParticipantIDs: []string{"bob:remote.test"},
		},
		Card: card, StartedByName: "Bob",
	}); err != nil {
		t.Fatal(err)
	}

	var updated int
	for _, event := range recorder.all() {
		switch event.Event.Event {
		case eventGroupCallStarted:
			t.Fatal("a stale start must not produce group_call_started")
		case eventGroupCallUpdated:
			updated++
			view, ok := event.Event.Data.(GroupCallView)
			if !ok || view.ID != "call-1" {
				t.Fatalf("updated payload = %#v", event.Event.Data)
			}
		}
	}
	if updated != len(chat.Members) {
		t.Fatalf("updated events = %d, want one per member", updated)
	}
	select {
	case <-push.sent:
		t.Fatal("a stale start pushed an offline member")
	case <-time.After(100 * time.Millisecond):
	}
}

func TestApplyFederatedEndedEventIsIdempotent(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Minute)
	endedAt := time.Now().UTC()

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	event := &FederatedGroupCallEvent{
		Type: "ended",
		Call: GroupCallView{
			ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
			StartedBy: "bob:remote.test", StartedAt: started,
			EndedAt: &endedAt, Status: model.GroupCallStatusEnded, EndReason: "empty",
		},
	}
	for range 2 {
		if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", event); err != nil {
			t.Fatal(err)
		}
	}

	call, ok := s.repos.GroupCalls.GetGroupCall(ctx, "call-1")
	if !ok || call.Status != model.GroupCallStatusEnded || call.EndReason != "empty" {
		t.Fatalf("call = %+v", call)
	}
	var ended int
	for _, event := range recorder.all() {
		if event.Event.Event == eventGroupCallEnded {
			ended++
		}
	}
	if ended != 2 {
		t.Fatalf("ended events = %d, want one per member", ended)
	}
}

func TestApplyFederatedEndedRetriesStoreFailure(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Minute)
	endedAt := time.Now().UTC()

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.testDB().Exec(`
		CREATE TRIGGER fail_group_call_end
		BEFORE UPDATE ON group_calls
		WHEN NEW.status = 'ended'
		BEGIN SELECT RAISE(ABORT, 'transient'); END`).Error; err != nil {
		t.Fatal(err)
	}

	event := &FederatedGroupCallEvent{
		Type: "ended",
		Call: GroupCallView{
			ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
			StartedBy: "bob:remote.test", StartedAt: started,
			EndedAt: &endedAt, Status: model.GroupCallStatusEnded, EndReason: "empty",
		},
	}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", event); err == nil {
		t.Fatal("a transient store failure must be returned for a retry")
	}
	if call, ok := s.repos.GroupCalls.GetGroupCall(ctx, "call-1"); !ok || call.Status != model.GroupCallStatusActive {
		t.Fatalf("call = %+v, want it still active after the failed end", call)
	}

	if err := s.testDB().Exec("DROP TRIGGER fail_group_call_end").Error; err != nil {
		t.Fatal(err)
	}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", event); err != nil {
		t.Fatalf("retry after the transient failure: %v", err)
	}
	if call, ok := s.repos.GroupCalls.GetGroupCall(ctx, "call-1"); !ok || call.Status != model.GroupCallStatusEnded {
		t.Fatalf("call = %+v, want it ended after the retry", call)
	}
}

func TestApplyFederatedUpdatedIgnoresEndedReplica(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	ended := time.Now().UTC()

	if err := s.repos.Chats.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: ended.Add(-time.Minute),
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: "bob:remote.test", StartedAt: ended.Add(-time.Minute),
		EndedAt: &ended, Status: model.GroupCallStatusEnded, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "updated",
		Call: GroupCallView{
			ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
			StartedBy: "bob:remote.test", StartedAt: ended.Add(-time.Minute),
			Status: model.GroupCallStatusActive,
		},
	}); err != nil {
		t.Fatal(err)
	}

	call, ok := s.repos.GroupCalls.GetGroupCall(ctx, "call-1")
	if !ok || call.Status != model.GroupCallStatusEnded {
		t.Fatalf("call = %+v", call)
	}
}

func TestApplyFederatedUpdatedBroadcastsToMembers(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Minute)

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	participants := []string{"bob:remote.test", "alice:localhost:8080"}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "updated",
		Call: GroupCallView{
			ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive, ParticipantIDs: participants,
			RekeyBy: "bob:remote.test",
		},
	}); err != nil {
		t.Fatal(err)
	}

	stored, ok := s.repos.GroupCalls.GetGroupCall(ctx, "call-1")
	if !ok || !slices.Equal(stored.ParticipantIDs, participants) || stored.RekeyBy != "bob:remote.test" {
		t.Fatalf("stored participants = %+v", stored)
	}

	var updated int
	for _, recorded := range recorder.all() {
		if recorded.Event.Event != eventGroupCallUpdated {
			continue
		}
		updated++
		view, ok := recorded.Event.Data.(GroupCallView)
		if !ok || view.ID != "call-1" || !slices.Equal(view.ParticipantIDs, participants) ||
			view.RekeyBy != "bob:remote.test" {

			t.Fatalf("updated payload = %#v", recorded.Event.Data)
		}
	}
	if updated != len(chat.Members) {
		t.Fatalf("updated events = %d, want one per member", updated)
	}
}

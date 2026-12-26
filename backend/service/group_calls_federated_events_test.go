package service

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"fast_chat/model"
)

func TestApplyFederatedEventRejectsCallFromAnotherChat(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Minute)

	chatA := &model.Chat{
		ID: "chat-a", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	chatB := &model.Chat{
		ID: "chat-b", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chatA); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chatB); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "shared-call", ChatID: chatB.ID, Room: liveKitRoom(chatB.ID),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	endedAt := time.Now().UTC()
	for _, event := range []*FederatedGroupCallEvent{
		{
			Type: "updated",
			Call: GroupCallView{
				ID: "shared-call", ChatID: chatA.ID, Room: liveKitRoom(chatA.ID),
				StartedBy: "bob:remote.test", StartedAt: started,
				Status: model.GroupCallStatusActive,
			},
		},
		{
			Type: "ended",
			Call: GroupCallView{
				ID: "shared-call", ChatID: chatA.ID, Room: liveKitRoom(chatA.ID),
				StartedBy: "bob:remote.test", StartedAt: started,
				EndedAt: &endedAt, Status: model.GroupCallStatusEnded, EndReason: "empty",
			},
		},
	} {
		if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", event); err != nil {
			t.Fatalf("%s: %v", event.Type, err)
		}
	}

	call, ok := s.repos.GroupCalls.GetGroupCall(ctx, "shared-call")
	if !ok || call.ChatID != chatB.ID || call.Status != model.GroupCallStatusActive {
		t.Fatalf("foreign call was changed: %+v", call)
	}
	if len(recorder.all()) != 0 {
		t.Fatalf("events = %+v, want none for a foreign call", recorder.all())
	}
}

func TestApplyFederatedStartedSkipsForeignCall(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Second)

	chatA := &model.Chat{
		ID: "chat-a", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	chatB := &model.Chat{
		ID: "chat-b", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chatA); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chatB); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chatB.ID, Room: liveKitRoom(chatB.ID),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "started",
		Call: GroupCallView{
			ID: "call-1", ChatID: chatA.ID, Room: liveKitRoom(chatA.ID),
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive,
		},
		Card: &model.Message{
			ID: "card-a", ChatID: chatA.ID, FromID: "bob:remote.test", FromNick: "Bob",
			Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
		},
	}); err != nil {
		t.Fatalf("foreign call must be a permanent skip: %v", err)
	}

	call, ok := s.repos.GroupCalls.GetGroupCall(ctx, "call-1")
	if !ok || call.ChatID != chatB.ID {
		t.Fatalf("call = %+v", call)
	}
	if _, err := s.repos.Messages.GetMessage(ctx, chatA.ID, "card-a"); err == nil {
		t.Fatal("card was inserted despite the id conflict")
	}
	if len(recorder.all()) != 0 {
		t.Fatalf("events = %+v, want none", recorder.all())
	}
}

func TestApplyFederatedStartedSkipsCardIDConflict(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()

	chat := &model.Chat{
		ID: "chat-a", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	other := &model.Chat{
		ID: "chat-b", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, other); err != nil {
		t.Fatal(err)
	}
	if err := s.testDB().Create(&model.Message{
		ID: "card-1", ChatID: other.ID, FromID: "bob:remote.test",
		Kind: model.MessageKindText, CreatedAt: started,
	}).Error; err != nil {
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
		t.Fatalf("card id conflict must be a permanent skip: %v", err)
	}

	if _, err := s.repos.Messages.GetMessage(ctx, chat.ID, "card-1"); err == nil {
		t.Fatal("a conflicting card was inserted")
	}
	if len(recorder.all()) != 0 {
		t.Fatalf("events = %+v, want none", recorder.all())
	}
}

func TestApplyFederatedInvalidViewIsRejected(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.repos.Chats.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name string
		view GroupCallView
	}{
		{"empty id", GroupCallView{
			ID: "", ChatID: "chat-1", Room: liveKitRoom("chat-1"),
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive,
		}},
		{"zero start", GroupCallView{
			ID: "call-1", ChatID: "chat-1", Room: liveKitRoom("chat-1"),
			StartedBy: "bob:remote.test", Status: model.GroupCallStatusActive,
		}},
		{"empty starter", GroupCallView{
			ID: "call-1", ChatID: "chat-1", Room: liveKitRoom("chat-1"),
			StartedAt: started, Status: model.GroupCallStatusActive,
		}},
		{"non-member starter", GroupCallView{
			ID: "call-1", ChatID: "chat-1", Room: liveKitRoom("chat-1"),
			StartedBy: "mallory:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive,
		}},
	}
	for _, c := range cases {
		if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
			Type: "updated", Call: c.view,
		}); !errors.Is(err, ErrInvalidGroupCallEvent) {
			t.Fatalf("%s: error = %v, want ErrInvalidGroupCallEvent", c.name, err)
		}
	}

	var stored int64
	if err := s.testDB().Model(&model.GroupCall{}).Count(&stored).Error; err != nil {
		t.Fatal(err)
	}
	if stored != 0 {
		t.Fatalf("stored calls = %d, want none", stored)
	}
	if len(recorder.all()) != 0 {
		t.Fatalf("events = %+v, want none", recorder.all())
	}
}

// The event path validates the view before the store, so an invalid replica
// row is unreachable through it. The defensive skip still has to hold for the
// other callers of the store method.

// The event path validates the view before the store, so an invalid replica
// row is unreachable through it. The defensive skip still has to hold for the
// other callers of the store method.
func TestUpsertFederatedEventCallSkipsInvalidReplica(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	stored, err := s.upsertFederatedEventCall(ctx, &model.GroupCall{
		ID: "", ChatID: "chat-1", OwnerServer: "remote.test",
		Status: model.GroupCallStatusActive,
	})
	if err != nil || stored {
		t.Fatalf("stored = %v, error = %v, want a permanent skip", stored, err)
	}
}

func TestUpsertFederatedEventCallSkipsIDConflict(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.repos.Chats.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-b", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-b", Room: liveKitRoom("chat-b"),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	stored, err := s.upsertFederatedEventCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-a", Room: liveKitRoom("chat-a"),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	})
	if err != nil || stored {
		t.Fatalf("stored = %v, error = %v, want a permanent skip", stored, err)
	}
}

func TestApplyFederatedGroupCallEventValidatesInput(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.repos.Chats.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}

	view := GroupCallView{
		ID: "call-1", ChatID: "chat-1", Room: liveKitRoom("chat-1"),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive,
	}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "", &FederatedGroupCallEvent{
		Type: "updated", Call: view,
	}); !errors.Is(err, ErrNotParticipant) {
		t.Fatalf("empty peer = %v, want ErrNotParticipant", err)
	}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "other.test", &FederatedGroupCallEvent{
		Type: "updated", Call: view,
	}); !errors.Is(err, ErrNotParticipant) {
		t.Fatalf("foreign peer = %v, want ErrNotParticipant", err)
	}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "bogus", Call: view,
	}); !errors.Is(err, ErrInvalidGroupCallEvent) {
		t.Fatalf("unknown type = %v, want ErrInvalidGroupCallEvent", err)
	}

	baseCard := &model.Message{
		ID: "card-1", ChatID: "chat-1", FromID: "bob:remote.test", FromNick: "Bob",
		Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
	}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "started", Call: view,
	}); !errors.Is(err, ErrInvalidGroupCallEvent) {
		t.Fatalf("missing card = %v, want ErrInvalidGroupCallEvent", err)
	}

	cases := []struct {
		name   string
		mutate func(*model.Message)
	}{
		{"empty id", func(card *model.Message) { card.ID = "" }},
		{"foreign chat", func(card *model.Message) { card.ChatID = "other-chat" }},
		{"foreign call", func(card *model.Message) { card.CallID = "other-call" }},
		{"foreign starter", func(card *model.Message) { card.FromID = "alice:localhost:8080" }},
		{"wrong kind", func(card *model.Message) { card.Kind = model.MessageKindText }},
	}
	for _, c := range cases {
		card := *baseCard
		c.mutate(&card)
		if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
			Type: "started", Call: view, Card: &card,
		}); !errors.Is(err, ErrInvalidGroupCallEvent) {
			t.Fatalf("%s: error = %v, want ErrInvalidGroupCallEvent", c.name, err)
		}
	}

	if _, err := s.repos.Messages.GetMessage(ctx, "chat-1", "card-1"); err == nil {
		t.Fatal("an invalid event stored a card")
	}
	if len(recorder.all()) != 0 {
		t.Fatalf("events = %+v, want none", recorder.all())
	}
}

func TestApplyFederatedStartedReplacesOlderCall(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	oldStarted := time.Now().UTC().Add(-time.Minute)
	newStarted := time.Now().UTC()

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: oldStarted,
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "old-call", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: oldStarted,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "started",
		Call: GroupCallView{
			ID: "new-call", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
			StartedBy: "bob:remote.test", StartedAt: newStarted,
			Status: model.GroupCallStatusActive,
		},
		Card: &model.Message{
			ID: "new-card", ChatID: chat.ID, FromID: "bob:remote.test", FromNick: "Bob",
			Kind: model.MessageKindGroupCall, CallID: "new-call", CreatedAt: newStarted,
		},
	}); err != nil {
		t.Fatal(err)
	}

	oldCall, ok := s.repos.GroupCalls.GetGroupCall(ctx, "old-call")
	if !ok || oldCall.Status != model.GroupCallStatusEnded || oldCall.EndReason != "replaced" {
		t.Fatalf("old call = %+v", oldCall)
	}

	var endedOld, startedNew bool
	endedBeforeStarted := false
	for _, event := range recorder.all() {
		switch event.Event.Event {
		case eventGroupCallEnded:
			view, ok := event.Event.Data.(GroupCallView)
			if ok && view.ID == "old-call" {
				endedOld = true
				endedBeforeStarted = !startedNew
			}
		case eventGroupCallStarted:
			payload, ok := event.Event.Data.(groupCallStartedEvent)
			if ok && payload.Call.ID == "new-call" {
				startedNew = true
			}
		}
	}
	if !endedOld || !startedNew {
		t.Fatalf("events = %+v, want ended old then started new", recorder.all())
	}
	if !endedBeforeStarted {
		t.Fatal("group_call_started was sent before group_call_ended")
	}
}

func TestApplyFederatedStaleStartIsSkipped(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	newer := time.Now().UTC()
	older := newer.Add(-10 * time.Minute)

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: older,
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "new-call", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: newer,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "started",
		Call: GroupCallView{
			ID: "old-call", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
			StartedBy: "bob:remote.test", StartedAt: older,
			Status: model.GroupCallStatusActive,
		},
		Card: &model.Message{
			ID: "old-card", ChatID: chat.ID, FromID: "bob:remote.test", FromNick: "Bob",
			Kind: model.MessageKindGroupCall, CallID: "old-call", CreatedAt: older,
		},
	}); err != nil {
		t.Fatalf("stale start must be a permanent skip: %v", err)
	}

	if _, ok := s.repos.GroupCalls.GetGroupCall(ctx, "old-call"); ok {
		t.Fatal("a stale start stored its call")
	}
	if _, err := s.repos.Messages.GetMessage(ctx, chat.ID, "old-card"); err == nil {
		t.Fatal("a stale start stored its card")
	}
	if len(recorder.all()) != 0 {
		t.Fatalf("events = %+v, want none", recorder.all())
	}
}

func TestApplyFederatedUpdatedReplacesOlderCall(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	oldStarted := time.Now().UTC().Add(-time.Minute)
	newStarted := time.Now().UTC()

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: oldStarted,
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "old-call", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: oldStarted,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "updated",
		Call: GroupCallView{
			ID: "new-call", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
			StartedBy: "bob:remote.test", StartedAt: newStarted,
			Status: model.GroupCallStatusActive, RekeyBy: "bob:remote.test",
		},
	}); err != nil {
		t.Fatal(err)
	}

	oldCall, ok := s.repos.GroupCalls.GetGroupCall(ctx, "old-call")
	if !ok || oldCall.Status != model.GroupCallStatusEnded || oldCall.EndReason != "replaced" {
		t.Fatalf("old call = %+v", oldCall)
	}

	var endedOld, updatedNew bool
	endedBeforeUpdated := false
	for _, event := range recorder.all() {
		switch event.Event.Event {
		case eventGroupCallEnded:
			view, ok := event.Event.Data.(GroupCallView)
			if ok && view.ID == "old-call" {
				endedOld = true
				endedBeforeUpdated = !updatedNew
			}
		case eventGroupCallUpdated:
			view, ok := event.Event.Data.(GroupCallView)
			if ok && view.ID == "new-call" {
				updatedNew = true
			}
		}
	}
	if !endedOld || !updatedNew {
		t.Fatalf("events = %+v, want ended old then updated new", recorder.all())
	}
	if !endedBeforeUpdated {
		t.Fatal("group_call_updated was sent before group_call_ended")
	}
}

func TestApplyFederatedStartedPushUsesCardNick(t *testing.T) {
	s := newFedTestService(t)
	push := &mockPushService{sent: make(chan []byte, 1)}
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

	select {
	case payload := <-push.sent:
		var body struct {
			Title string `json:"title"`
			Data  struct {
				FromID   string `json:"fromId"`
				FromNick string `json:"fromNick"`
			} `json:"data"`
		}
		if err := json.Unmarshal(payload, &body); err != nil {
			t.Fatal(err)
		}
		if body.Title != "Bob" || body.Data.FromNick != "Bob" {
			t.Fatalf("push title = %q, data = %+v", body.Title, body.Data)
		}
		if body.Data.FromID != "bob:remote.test" {
			t.Fatalf("push fromId = %q", body.Data.FromID)
		}
	case <-time.After(time.Second):
		t.Fatal("no push for the offline member")
	}
}

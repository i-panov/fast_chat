package service

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"fast_chat/calls"
	"fast_chat/config"
	"fast_chat/model"
)

func TestGroupCallForChatReturnsLiveView(t *testing.T) {
	s, admin, alice, bob, chatID := newGroupCallService(t)
	ctx := context.Background()

	if view, found, err := s.GroupCallForChat(ctx, alice.ID, chatID); err != nil || found || view != nil {
		t.Fatalf("chat without a call = %+v, %v, %v", view, found, err)
	}
	if _, _, err := s.GroupCallForChat(ctx, alice.ID, "missing"); !errors.Is(err, ErrChatNotFound) {
		t.Fatalf("missing chat error = %v", err)
	}

	join, err := s.JoinGroupCall(ctx, alice.ID, chatID)
	if err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC()
	admin.rooms["chat:"+chatID] = []calls.LiveKitParticipant{
		{Identity: bob.ID, JoinedAt: now.Add(-time.Minute)},
		{Identity: alice.ID, JoinedAt: now},
	}

	view, found, err := s.GroupCallForChat(ctx, bob.ID, chatID)
	if err != nil {
		t.Fatal(err)
	}
	if !found || view == nil || view.ID != join.Call.ID || view.ParticipantCount != 2 || view.RekeyBy != bob.ID {
		t.Fatalf("view = %+v, found=%v", view, found)
	}

	carol, err := s.repos.Users.CreateUser(ctx, "carol@test.local", "carol", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.GroupCallForChat(ctx, carol.ID, chatID); !errors.Is(err, ErrNotParticipant) {
		t.Fatalf("outsider error = %v", err)
	}
}

func TestGroupCallByIDReturnsEndedCallToMembersOnly(t *testing.T) {
	s, _, alice, bob, chatID := newGroupCallService(t)
	ctx := context.Background()

	join, err := s.JoinGroupCall(ctx, alice.ID, chatID)
	if err != nil {
		t.Fatal(err)
	}
	call, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID)
	if !ok {
		t.Fatal("call is not active")
	}
	if _, ok := s.repos.GroupCalls.EndGroupCall(ctx, call.ID, "empty", time.Now().UTC()); !ok {
		t.Fatal("end failed")
	}

	view, err := s.GroupCallByID(ctx, bob.ID, join.Call.ID)
	if err != nil {
		t.Fatal(err)
	}
	if view.Status != model.GroupCallStatusEnded || view.EndReason != "empty" {
		t.Fatalf("view = %+v", view)
	}

	carol, err := s.repos.Users.CreateUser(ctx, "carol@test.local", "carol", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.GroupCallByID(ctx, carol.ID, join.Call.ID); !errors.Is(err, ErrNotParticipant) {
		t.Fatalf("outsider error = %v", err)
	}
	if _, err := s.GroupCallByID(ctx, alice.ID, "missing"); !errors.Is(err, ErrGroupCallNotFound) {
		t.Fatalf("missing call error = %v", err)
	}
}

func TestChatViewCarriesActiveGroupCall(t *testing.T) {
	s, _, alice, bob, chatID := newGroupCallService(t)
	ctx := context.Background()

	chat, ok := s.repos.Chats.GetChat(ctx, chatID)
	if !ok {
		t.Fatal("chat not found")
	}

	view := s.ChatViewFor(ctx, chat, bob.ID)
	if view.ActiveGroupCall != nil {
		t.Fatalf("call before join = %+v", view.ActiveGroupCall)
	}

	join, err := s.JoinGroupCall(ctx, alice.ID, chatID)
	if err != nil {
		t.Fatal(err)
	}

	view = s.ChatViewFor(ctx, chat, bob.ID)
	if view.ActiveGroupCall == nil || view.ActiveGroupCall.ID != join.Call.ID {
		t.Fatalf("active call in view = %+v", view.ActiveGroupCall)
	}

	call, _ := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID)
	if _, ok := s.repos.GroupCalls.EndGroupCall(ctx, call.ID, "empty", time.Now().UTC()); !ok {
		t.Fatal("end failed")
	}
	view = s.ChatViewFor(ctx, chat, bob.ID)
	if view.ActiveGroupCall != nil {
		t.Fatalf("ended call still in view = %+v", view.ActiveGroupCall)
	}
}

// markGroupParticipant puts one user into the live SFU room of the test.

func TestStartCallRejectsUserInGroupCall(t *testing.T) {
	s, admin, alice, bob, groupChatID := newGroupCallService(t)
	s.SetCallManager(calls.NewManager(nil))
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, groupChatID); err != nil {
		t.Fatal(err)
	}
	markGroupParticipant(admin, groupChatID, alice.ID)

	privateChat, err := s.repos.Chats.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := s.StartCall(ctx, alice.ID, privateChat.ID, "offer"); !errors.Is(err, calls.ErrBusyCaller) {
		t.Fatalf("error = %v, want ErrBusyCaller", err)
	}
}

func TestStartCallRejectsCalleeInGroupCall(t *testing.T) {
	s, admin, alice, bob, groupChatID := newGroupCallService(t)
	s.SetCallManager(calls.NewManager(nil))
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, bob.ID, groupChatID); err != nil {
		t.Fatal(err)
	}
	markGroupParticipant(admin, groupChatID, bob.ID)

	privateChat, err := s.repos.Chats.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := s.StartCall(ctx, alice.ID, privateChat.ID, "offer"); !errors.Is(err, calls.ErrBusyCallee) {
		t.Fatalf("error = %v, want ErrBusyCallee", err)
	}
}

func TestJoinGroupCallRejectsUserInDirectCall(t *testing.T) {
	s, _, alice, bob, groupChatID := newGroupCallService(t)
	s.SetCallManager(calls.NewManager(nil))
	ctx := context.Background()

	privateChat, err := s.repos.Chats.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.StartCall(ctx, alice.ID, privateChat.ID, "offer"); err != nil {
		t.Fatal(err)
	}

	if _, err := s.JoinGroupCall(ctx, alice.ID, groupChatID); !errors.Is(err, calls.ErrBusyCaller) {
		t.Fatalf("error = %v, want ErrBusyCaller", err)
	}
}

// A call that was created while the callee was free can still ring when the
// callee joins a group call: accepting it must be refused.

// A call that was created while the callee was free can still ring when the
// callee joins a group call: accepting it must be refused.
func TestAcceptCallRejectsUserInGroupCall(t *testing.T) {
	s, admin, alice, bob, groupChatID := newGroupCallService(t)
	s.SetCallManager(calls.NewManager(nil))
	ctx := context.Background()

	privateChat, err := s.repos.Chats.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	call, err := s.calls.CreateCall(alice.ID, bob.ID, privateChat.ID, "offer")
	if err != nil {
		t.Fatal(err)
	}

	// JoinGroupCall itself refuses a user with a ringing call, so the race
	// is simulated by creating the group call row and the SFU participant
	// directly.
	if _, _, err := s.repos.GroupCalls.CreateGroupCall(ctx, groupChatID, bob.ID, "group-call", "card"); err != nil {
		t.Fatal(err)
	}
	markGroupParticipant(admin, groupChatID, bob.ID)

	if _, err := s.AcceptCall(ctx, bob.ID, call.ID, "answer"); !errors.Is(err, calls.ErrBusyCaller) {
		t.Fatalf("error = %v, want ErrBusyCaller", err)
	}
}

func TestFederatedInviteRejectsCalleeInGroupCall(t *testing.T) {
	s, admin, _, bob, groupChatID := newGroupCallService(t)
	s.SetCallManager(calls.NewManager(nil))
	s.SetFederationClient(&fakeFed{})
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, bob.ID, groupChatID); err != nil {
		t.Fatal(err)
	}
	markGroupParticipant(admin, groupChatID, bob.ID)

	privateChat, err := s.repos.Chats.CreateChat(ctx, bob.ID, "carol:remote.test", "remote.test")
	if err != nil {
		t.Fatal(err)
	}

	err = s.HandleFederatedInvite(ctx, "remote.test", "fed-1", privateChat.ID, "carol:remote.test", bob.ID, "offer", nil)
	if !errors.Is(err, calls.ErrBusyCallee) {
		t.Fatalf("error = %v, want ErrBusyCallee", err)
	}
}

func TestJoinGroupCallRejectsRingingFederatedCall(t *testing.T) {
	s, _, _, bob, groupChatID := newGroupCallService(t)
	s.SetCallManager(calls.NewManager(nil))
	s.SetFederationClient(&fakeFed{})
	ctx := context.Background()

	privateChat, err := s.repos.Chats.CreateChat(ctx, bob.ID, "carol:remote.test", "remote.test")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.HandleFederatedInvite(ctx, "remote.test", "fed-2", privateChat.ID, "carol:remote.test", bob.ID, "offer", nil); err != nil {
		t.Fatal(err)
	}

	if _, err := s.JoinGroupCall(ctx, bob.ID, groupChatID); !errors.Is(err, calls.ErrBusyCaller) {
		t.Fatalf("error = %v, want ErrBusyCaller", err)
	}
}

func TestAcceptFederatedCallRejectsUserInGroupCall(t *testing.T) {
	s, admin, _, bob, groupChatID := newGroupCallService(t)
	s.SetCallManager(calls.NewManager(nil))
	s.SetFederationClient(&fakeFed{})
	ctx := context.Background()

	privateChat, err := s.repos.Chats.CreateChat(ctx, bob.ID, "carol:remote.test", "remote.test")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.HandleFederatedInvite(ctx, "remote.test", "fed-3", privateChat.ID, "carol:remote.test", bob.ID, "offer", nil); err != nil {
		t.Fatal(err)
	}

	// The callee enters a group call after the invite was sent; simulating
	// the membership directly keeps the invite path itself out of the way.
	if _, _, err := s.repos.GroupCalls.CreateGroupCall(ctx, groupChatID, bob.ID, "group-fed", "card"); err != nil {
		t.Fatal(err)
	}
	markGroupParticipant(admin, groupChatID, bob.ID)

	if _, err := s.AcceptCall(ctx, bob.ID, "fed-3", "answer"); !errors.Is(err, calls.ErrBusyCaller) {
		t.Fatalf("error = %v, want ErrBusyCaller", err)
	}
}

func TestReplicaCallUsesStoredParticipantsAndBusyCheck(t *testing.T) {
	ctx := context.Background()
	s, replica := newReplicaCallService(t, ctx)

	view := s.groupCallViewWithLive(ctx, replica)
	if view.ParticipantCount != 1 || !slices.Equal(view.ParticipantIDs, []string{"bob:remote.test"}) {
		t.Fatalf("view = %+v", view)
	}
	if !s.userInGroupCall(ctx, "bob:remote.test") {
		t.Fatal("replica participant must count as busy")
	}
	if s.userInGroupCall(ctx, "carol:remote.test") {
		t.Fatal("an SFU participant missing from the replica snapshot must not be busy")
	}
}

func TestAttachGroupCallViewsUsesReplicaSnapshot(t *testing.T) {
	ctx := context.Background()
	s, replica := newReplicaCallService(t, ctx)
	messages := []model.Message{{
		ID: "card-replica", ChatID: replica.ChatID,
		Kind: model.MessageKindGroupCall, CallID: replica.ID,
	}}

	s.attachGroupCallViews(ctx, messages)

	if messages[0].GroupCall == nil {
		t.Fatal("the card has no call view")
	}
	view := messages[0].GroupCall
	if view.ParticipantCount != 1 || !slices.Equal(view.ParticipantIDs, []string{"bob:remote.test"}) {
		t.Fatalf("view = %+v", view)
	}
}

func TestAttachGroupCallViewsUsesLiveCountForLocalCall(t *testing.T) {
	s, admin, alice, bob, chatID := newGroupCallService(t)
	ctx := context.Background()

	call, _, err := s.repos.GroupCalls.CreateGroupCall(ctx, chatID, alice.ID, "call-local", "card-local")
	if err != nil {
		t.Fatal(err)
	}
	admin.rooms[liveKitRoom(chatID)] = []calls.LiveKitParticipant{
		{Identity: alice.ID},
		{Identity: bob.ID},
	}

	messages := []model.Message{{
		ID: "card-local", ChatID: chatID,
		Kind: model.MessageKindGroupCall, CallID: call.ID,
	}}
	s.attachGroupCallViews(ctx, messages)

	if messages[0].GroupCall == nil || messages[0].GroupCall.ParticipantCount != 2 {
		t.Fatalf("view = %+v", messages[0].GroupCall)
	}
}

func TestReplicaBusyCheckRequiresChatMembership(t *testing.T) {
	ctx := context.Background()

	t.Run("chat row is gone", func(t *testing.T) {
		s := newTestServiceContext(ctx, t)
		replica := &model.GroupCall{
			ID: "call-orphan", ChatID: "missing-chat", Room: "chat:missing-chat",
			StartedBy: "bob:remote.test", StartedAt: time.Now().UTC(),
			Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
			ParticipantIDs: []string{"bob:remote.test"},
		}
		if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, replica); err != nil {
			t.Fatal(err)
		}

		if s.userInGroupCall(ctx, "bob:remote.test") {
			t.Fatal("a replica without its chat row must not make anyone busy")
		}
	})

	t.Run("user is not a member", func(t *testing.T) {
		s, replica := newReplicaCallService(t, ctx)
		replica.ParticipantIDs = []string{"erin:remote.test"}
		if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, replica); err != nil {
			t.Fatal(err)
		}

		if s.userInGroupCall(ctx, "erin:remote.test") {
			t.Fatal("a replica must not make a non-member busy")
		}
	})
}

func TestReplicaBusyCheckAcceptsLocalParticipant(t *testing.T) {
	ctx := context.Background()
	s, replica := newReplicaCallService(t, ctx)

	replica.ParticipantIDs = []string{"alice:localhost:8080"}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, replica); err != nil {
		t.Fatal(err)
	}

	if !s.userInGroupCall(ctx, "alice:localhost:8080") {
		t.Fatal("a local participant of a replica must count as busy")
	}
}

func TestReplicaBusyCheckWorksWithoutLiveKit(t *testing.T) {
	ctx := context.Background()
	s, _ := newReplicaCallService(t, ctx)
	s.cfg.LiveKit.Enabled = false

	if !s.userInGroupCall(ctx, "bob:remote.test") {
		t.Fatal("a replica must keep its participants busy without a local SFU")
	}
}

func TestGroupCallMembershipChangedIgnoresReplica(t *testing.T) {
	ctx := context.Background()
	s, replica := newReplicaCallService(t, ctx)
	recorder := &eventRecorder{}
	s.events = recorder

	s.groupCallMembershipChanged(ctx, replica.ChatID)

	if events := recorder.all(); len(events) != 0 {
		t.Fatalf("events = %+v, want none for a replica", events)
	}

	stored, ok := s.repos.GroupCalls.GetGroupCall(ctx, replica.ID)
	if !ok || !slices.Equal(stored.ParticipantIDs, []string{"bob:remote.test"}) {
		t.Fatalf("replica snapshot was overwritten: %+v", stored)
	}
}

func TestRemoveChatMemberSkipsReplicaSFU(t *testing.T) {
	ctx := context.Background()
	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	admin := &fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}}
	s.SetLiveKitAdmin(admin)

	chat := &model.Chat{
		ID: "chat-replica", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: time.Now().UTC(),
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"alice:localhost:8080", "bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	if _, err := s.RemoveChatMember(ctx, chat.ID, "alice:localhost:8080", "alice:localhost:8080"); err != nil {
		t.Fatal(err)
	}
	if len(admin.removed) != 0 {
		t.Fatalf("a replica touched the local SFU: %v", admin.removed)
	}
}

func TestRemoveChatMemberRemovesLocalCallParticipant(t *testing.T) {
	s, admin, alice, bob, chatID := newGroupCallService(t)
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RemoveChatMember(ctx, chatID, bob.ID, alice.ID); err != nil {
		t.Fatal(err)
	}

	want := liveKitRoom(chatID) + "/" + bob.ID
	if !slices.Contains(admin.removed, want) {
		t.Fatalf("removed = %v, want %q", admin.removed, want)
	}
}

func TestDeleteChatDoesNotCloseReplicaRoom(t *testing.T) {
	s, admin, chat := newReplicaDeleteService(t)

	if err := s.DeleteChat(context.Background(), chat); err != nil {
		t.Fatal(err)
	}
	if len(admin.closed) != 0 {
		t.Fatalf("closed rooms = %v, want none for a replica", admin.closed)
	}
}

func TestAdminDeleteChatDoesNotCloseReplicaRoom(t *testing.T) {
	s, admin, chat := newReplicaDeleteService(t)
	ctx := context.Background()

	if _, err := s.repos.Users.CreateUser(ctx, "admin@test.local", "admin", "localhost:8080", time.Hour); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Admin.AdminSetUserAdmin(ctx, "admin:localhost:8080", true, nil); err != nil {
		t.Fatal(err)
	}

	if err := s.AdminDeleteChat(ctx, "admin:localhost:8080", chat.ID); err != nil {
		t.Fatal(err)
	}
	if len(admin.closed) != 0 {
		t.Fatalf("closed rooms = %v, want none for a replica", admin.closed)
	}
}

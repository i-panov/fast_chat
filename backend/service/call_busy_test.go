package service

import (
	"context"
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"fast_chat/calls"
)

// newDirectRingingService builds a service where caller rings callee in a
// private chat. It returns the service, both user IDs and the call ID.
func newDirectRingingService(t *testing.T) (*Service, string, string, string) {
	t.Helper()

	ctx := context.Background()

	s, _, alice, bob, _ := newGroupCallService(t)
	s.SetCallManager(calls.NewManager(nil))

	privateChat, err := s.repos.Chats.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	call, err := s.calls.CreateCall(alice.ID, bob.ID, privateChat.ID, "offer")
	if err != nil {
		t.Fatal(err)
	}

	return s, alice.ID, bob.ID, call.ID
}

// newDirectEndedService builds the ringing service above and ends the call.
// It returns the service and both user IDs.
func newDirectEndedService(t *testing.T) (*Service, string, string) {
	t.Helper()

	s, caller, callee, callID := newDirectRingingService(t)
	if _, err := s.calls.EndCall(callID, calls.ReasonHangup); err != nil {
		t.Fatal(err)
	}

	return s, caller, callee
}

// newShadowRingingService builds a service where bob holds a ringing inbound
// federated shadow. It returns the service and the callee ID.
func newShadowRingingService(t *testing.T) (*Service, string) {
	t.Helper()

	ctx := context.Background()

	s := newTestService(t)
	s.SetCallManager(calls.NewManager(nil))
	s.SetFederationClient(&fakeFed{})

	bob, err := s.repos.Users.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	privateChat, err := s.repos.Chats.CreateChat(ctx, bob.ID, "carol:remote.test", "remote.test")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.HandleFederatedInvite(ctx, "remote.test", "fed-busy-1", privateChat.ID, "carol:remote.test", bob.ID, "offer", nil); err != nil {
		t.Fatal(err)
	}

	return s, bob.ID
}

// newBusyGroupService builds a service where the user sits in a live owned
// group call. It returns the service, the user ID and the chat ID.
func newBusyGroupService(t *testing.T) (*Service, string, string) {
	t.Helper()

	ctx := context.Background()

	s, admin, alice, _, groupChatID := newGroupCallService(t)
	s.SetCallManager(calls.NewManager(nil))

	if _, err := s.JoinGroupCall(ctx, alice.ID, groupChatID); err != nil {
		t.Fatal(err)
	}
	markGroupParticipant(admin, groupChatID, alice.ID)

	return s, alice.ID, groupChatID
}

// TestMediaBusy unifies the "one media session per user" predicate: a live
// direct call (local or federated shadow) or any live group call except the
// excluded chat counts as busy.
func TestMediaBusy(t *testing.T) {
	t.Run("live direct call is busy for both sides", func(t *testing.T) {
		s, caller, callee, _ := newDirectRingingService(t)
		ctx := context.Background()
		for _, user := range []string{caller, callee} {
			if !s.mediaBusy(ctx, user, "") {
				t.Fatalf("user %s of a live direct call is not busy", user)
			}
		}
	})

	t.Run("ended direct call is not busy", func(t *testing.T) {
		s, caller, callee := newDirectEndedService(t)
		ctx := context.Background()
		for _, user := range []string{caller, callee} {
			if s.mediaBusy(ctx, user, "") {
				t.Fatalf("user %s of an ended direct call is still busy", user)
			}
		}
	})

	t.Run("ringing federated shadow is busy", func(t *testing.T) {
		s, callee := newShadowRingingService(t)
		if !s.mediaBusy(context.Background(), callee, "") {
			t.Fatal("callee of a ringing federated shadow is not busy")
		}
	})

	t.Run("live owned group call is busy", func(t *testing.T) {
		s, user, _ := newBusyGroupService(t)
		if !s.mediaBusy(context.Background(), user, "") {
			t.Fatal("participant of a live group call is not busy")
		}
	})

	t.Run("live replica group call is busy", func(t *testing.T) {
		s, _ := newReplicaCallService(t, context.Background())
		ctx := context.Background()
		if !s.mediaBusy(ctx, "bob:remote.test", "") {
			t.Fatal("participant of a live replica group call is not busy")
		}
		if s.mediaBusy(ctx, "carol:remote.test", "") {
			t.Fatal("non-participant of a replica group call is busy")
		}
	})

	t.Run("exceptChatID skips only that chat", func(t *testing.T) {
		s, user, chat := newBusyGroupService(t)
		ctx := context.Background()
		cases := []struct {
			name   string
			except string
			want   bool
		}{
			{"same chat", chat, false},
			{"other chat", "other-chat", true},
			{"empty", "", true},
		}
		for _, tc := range cases {
			if got := s.mediaBusy(ctx, user, tc.except); got != tc.want {
				t.Fatalf("%s: mediaBusy = %v, want %v", tc.name, got, tc.want)
			}
		}
	})

	t.Run("user without any session is not busy", func(t *testing.T) {
		s := newTestService(t)
		s.SetCallManager(calls.NewManager(nil))
		if s.mediaBusy(context.Background(), "nobody:localhost:8080", "") {
			t.Fatal("user without any session is busy")
		}
	})
}

type slowLiveKitAdmin struct {
	aliceID     string
	delay       time.Duration
	targetRoom  string
	inFlight    atomic.Int32
	maxInFlight atomic.Int32
}

func (a *slowLiveKitAdmin) Participants(ctx context.Context, room string) ([]calls.LiveKitParticipant, error) {
	a.noteStart()
	defer a.inFlight.Add(-1)
	select {
	case <-time.After(a.delay):
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if room == a.targetRoom {
		return []calls.LiveKitParticipant{{Identity: a.aliceID}}, nil
	}
	return nil, nil
}

func (a *slowLiveKitAdmin) RemoveParticipant(context.Context, string, string) error { return nil }

func (a *slowLiveKitAdmin) RoomExists(ctx context.Context, _ string) (bool, error) {
	a.noteStart()
	defer a.inFlight.Add(-1)
	select {
	case <-time.After(a.delay):
	case <-ctx.Done():
		return false, ctx.Err()
	}
	return true, nil
}

func (a *slowLiveKitAdmin) CloseRoom(context.Context, string) error { return nil }

func (a *slowLiveKitAdmin) noteStart() {
	cur := a.inFlight.Add(1)
	for {
		prev := a.maxInFlight.Load()
		if cur <= prev || a.maxInFlight.CompareAndSwap(prev, cur) {
			return
		}
	}
}

// Many active calls must be checked through a bounded pipeline, not one
// sequential SFU round trip per room.
func TestUserInGroupCallChecksRoomsInParallel(t *testing.T) {
	s := newTestService(t)
	s.cfg.LiveKit.Enabled = true
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	const roomCount = 12
	admin := &slowLiveKitAdmin{delay: 50 * time.Millisecond, aliceID: alice.ID}
	for i := range roomCount {
		chat, err := s.repos.Chats.CreateGroupChat(ctx, fmt.Sprintf("team-%d", i), alice.ID, nil, "")
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := s.repos.GroupCalls.CreateGroupCall(ctx, chat.ID, alice.ID, fmt.Sprintf("call-%d", i), fmt.Sprintf("msg-%d", i)); err != nil {
			t.Fatal(err)
		}
		if i == roomCount-1 {
			admin.targetRoom = liveKitRoom(chat.ID)
		}
	}
	s.SetLiveKitAdmin(admin)

	started := time.Now()
	if !s.userInGroupCallExcept(ctx, alice.ID, "") {
		t.Fatal("user in the last active call was reported not busy")
	}
	elapsed := time.Since(started)
	if admin.maxInFlight.Load() < 2 {
		t.Fatalf("SFU checks ran sequentially (max in flight = %d)", admin.maxInFlight.Load())
	}
	if elapsed >= time.Duration(roomCount)*admin.delay {
		t.Fatalf("busy check took %v, want less than sequential %v", elapsed, time.Duration(roomCount)*admin.delay)
	}
}

package service

import (
	"context"
	"testing"
	"time"

	"fast_chat/model"
)

// lastSeenFor stores a session activity instant for a test user.
func lastSeenFor(t *testing.T, s *Service, userID string, at time.Time) {
	t.Helper()

	if _, _, err := s.repos.Auth.CreateSession(context.Background(), userID, "test-device", "Test", "ua", time.Hour); err != nil {
		t.Fatal(err)
	}
	if err := s.testDB().Model(&model.Session{}).
		Where("user_id = ?", userID).
		Update("last_seen_at", at).Error; err != nil {
		t.Fatal(err)
	}
}

// presencePayloads indexes the presence events by recipient and counts them,
// so a dedupe regression is visible.
func presencePayloads(recorder *eventRecorder) (map[string]map[string]any, map[string]int) {
	payloads := make(map[string]map[string]any)
	counts := make(map[string]int)
	for _, event := range recorder.all() {
		if event.Event.Event != eventUserStatusChanged {
			continue
		}
		data, _ := event.Event.Data.(map[string]any)
		payloads[event.UserID] = data
		counts[event.UserID]++
	}

	return payloads, counts
}

func memberByID(t *testing.T, members []MemberView, memberID string) MemberView {
	t.Helper()

	for _, member := range members {
		if member.ID == memberID {
			return member
		}
	}
	t.Fatalf("member %s is missing from the view", memberID)

	return MemberView{}
}

func TestChatViewCarriesLastSeenForPrivateMembersOnly(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	bob, err := s.repos.Users.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	seen := time.Now().UTC().Add(-2 * time.Hour).Truncate(time.Second)
	lastSeenFor(t, s, bob.ID, seen)

	private, err := s.CreatePrivateChat(ctx, alice.ID, bob.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	chat, ok := s.repos.Chats.GetChat(ctx, private.ID)
	if !ok {
		t.Fatal("private chat is missing")
	}
	view := s.ChatViewFor(ctx, chat, alice.ID)
	bobView := memberByID(t, view.Members, bob.ID)
	if bobView.LastSeenAt == nil || !bobView.LastSeenAt.Equal(seen) {
		t.Fatalf("last seen = %v, want %v", bobView.LastSeenAt, seen)
	}

	group, err := s.CreateGroupChat(ctx, alice.ID, "Team", []string{bob.ID})
	if err != nil {
		t.Fatal(err)
	}
	groupChat, ok := s.repos.Chats.GetChat(ctx, group.ID)
	if !ok {
		t.Fatal("group chat is missing")
	}
	groupView := s.ChatViewFor(ctx, groupChat, alice.ID)
	for _, member := range groupView.Members {
		if member.LastSeenAt != nil {
			t.Fatalf("group member %s leaks last seen: %v", member.ID, member.LastSeenAt)
		}
	}

	// A bot chat is private too, but a bot never has a last-seen trail even
	// if a session row exists for it.
	created, err := s.CreateBot(ctx, alice.ID, "weather_bot", "Weather")
	if err != nil {
		t.Fatal(err)
	}
	lastSeenFor(t, s, created.User.ID, seen)
	botChat, err := s.CreatePrivateChat(ctx, alice.ID, created.User.ID, true)
	if err != nil {
		t.Fatal(err)
	}
	botModel, ok := s.repos.Chats.GetChat(ctx, botChat.ID)
	if !ok {
		t.Fatal("bot chat is missing")
	}
	botView := s.ChatViewFor(ctx, botModel, alice.ID)
	if got := memberByID(t, botView.Members, created.User.ID); got.LastSeenAt != nil {
		t.Fatalf("bot leaks last seen: %v", got.LastSeenAt)
	}

	// The self chat has one member and must never carry the field.
	self, err := s.repos.Chats.EnsureSelfChat(ctx, alice.ID)
	if err != nil {
		t.Fatal(err)
	}
	selfView := s.ChatViewFor(ctx, self, alice.ID)
	for _, member := range selfView.Members {
		if member.LastSeenAt != nil {
			t.Fatalf("self chat leaks last seen: %v", member.LastSeenAt)
		}
	}
}

func TestSyncChatsCarryLastSeenForPrivateMembersOnly(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	bob, err := s.repos.Users.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	seen := time.Now().UTC().Add(-time.Hour).Truncate(time.Second)
	lastSeenFor(t, s, bob.ID, seen)
	if _, err := s.CreatePrivateChat(ctx, alice.ID, bob.ID, false); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateGroupChat(ctx, alice.ID, "Team", []string{bob.ID}); err != nil {
		t.Fatal(err)
	}

	chats, err := s.repos.Users.GetUserChatsE(ctx, alice.ID)
	if err != nil {
		t.Fatal(err)
	}
	views, err := s.buildChats(ctx, chats, alice.ID, nil)
	if err != nil {
		t.Fatal(err)
	}

	privateSeen := false
	for _, view := range views {
		if view.Type == chatTypeGroup {
			for _, member := range view.Members {
				if member.LastSeenAt != nil {
					t.Fatalf("sync group leaks last seen: %v", member.LastSeenAt)
				}
			}

			continue
		}
		if view.Type != callChatTypePrivate {
			continue
		}
		for _, member := range view.Members {
			if member.ID != bob.ID {
				continue
			}
			if member.LastSeenAt == nil || !member.LastSeenAt.Equal(seen) {
				t.Fatalf("sync private last seen = %v, want %v", member.LastSeenAt, seen)
			}
			privateSeen = true
		}
	}
	if !privateSeen {
		t.Fatal("sync did not return the private peer")
	}
}

func TestSyncMasksBlockedPeerPresence(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	bob, err := s.repos.Users.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	lastSeenFor(t, s, alice.ID, time.Now().UTC().Add(-time.Hour))
	s.repos.Presence.SetPresence(alice.ID, true)
	private, err := s.CreatePrivateChat(ctx, alice.ID, bob.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.BlockUser(ctx, alice.ID, bob.ID); err != nil {
		t.Fatal(err)
	}

	resp, err := s.Sync(ctx, bob.ID, time.Now().UTC().Add(-time.Hour), "", 0)
	if err != nil {
		t.Fatal(err)
	}
	if resp.OnlineStatus[alice.ID] {
		t.Fatal("sync leaked the blocked peer online status")
	}

	found := false
	for _, view := range resp.Chats {
		if view.ID != private.ID {
			continue
		}
		found = true
		aliceView := memberByID(t, view.Members, alice.ID)
		if aliceView.Online {
			t.Fatal("sync chat leaked the blocked peer online status")
		}
		if aliceView.LastSeenAt != nil {
			t.Fatalf("sync chat leaked the blocked peer last seen: %v", aliceView.LastSeenAt)
		}
	}
	if !found {
		t.Fatal("sync did not return the private chat")
	}
}

func TestBlockedPeerDoesNotLeakLastSeen(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	bob, err := s.repos.Users.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	lastSeenFor(t, s, bob.ID, time.Now().UTC().Add(-time.Hour))
	private, err := s.CreatePrivateChat(ctx, alice.ID, bob.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.BlockUser(ctx, alice.ID, bob.ID); err != nil {
		t.Fatal(err)
	}

	chat, ok := s.repos.Chats.GetChat(ctx, private.ID)
	if !ok {
		t.Fatal("private chat is missing")
	}
	view := s.ChatViewFor(ctx, chat, alice.ID)
	bobView := memberByID(t, view.Members, bob.ID)
	if bobView.Online {
		t.Fatal("blocked peer is still online")
	}
	if bobView.LastSeenAt != nil {
		t.Fatalf("blocked peer leaks last seen: %v", bobView.LastSeenAt)
	}
}

func TestOfflinePresenceEventCarriesLastSeen(t *testing.T) {
	s := newTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	bob, err := s.repos.Users.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	carol, err := s.repos.Users.CreateUser(ctx, "carol@test.local", "carol", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	dave, err := s.repos.Users.CreateUser(ctx, "dave@test.local", "dave", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	erin, err := s.repos.Users.CreateUser(ctx, "erin@test.local", "erin", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	seen := time.Now().UTC().Add(-time.Hour).Truncate(time.Second)
	lastSeenFor(t, s, bob.ID, seen)

	if _, err := s.CreatePrivateChat(ctx, alice.ID, bob.ID, false); err != nil {
		t.Fatal(err)
	}
	// Carol shares only a group with Bob: presence, no instant.
	if _, err := s.CreateGroupChat(ctx, bob.ID, "Team", []string{carol.ID}); err != nil {
		t.Fatal(err)
	}
	// Dave shares a group and a direct chat: one event, with the instant.
	if _, err := s.CreatePrivateChat(ctx, dave.ID, bob.ID, false); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateGroupChat(ctx, bob.ID, "Team 2", []string{dave.ID}); err != nil {
		t.Fatal(err)
	}
	// Erin is blocked in the direct chat but still shares a group: the
	// group transition must survive, without the instant.
	if _, err := s.CreatePrivateChat(ctx, erin.ID, bob.ID, false); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateGroupChat(ctx, bob.ID, "Team 3", []string{erin.ID}); err != nil {
		t.Fatal(err)
	}
	if err := s.BlockUser(ctx, bob.ID, erin.ID); err != nil {
		t.Fatal(err)
	}

	s.BroadcastUserStatus(ctx, bob.ID, false)

	payloads, counts := presencePayloads(recorder)
	if counts[dave.ID] != 1 {
		t.Fatalf("dave got %d events, want exactly one", counts[dave.ID])
	}
	if counts[alice.ID] != 1 {
		t.Fatalf("alice got %d events, want exactly one", counts[alice.ID])
	}
	if counts[carol.ID] != 1 {
		t.Fatalf("carol got %d events, want exactly one", counts[carol.ID])
	}
	if counts[erin.ID] != 1 {
		t.Fatalf("erin got %d events, want exactly one", counts[erin.ID])
	}

	for _, id := range []string{alice.ID, dave.ID} {
		value, ok := payloads[id][keyLastSeenAt]
		if !ok {
			t.Fatalf("direct recipient %s has no lastSeenAt", id)
		}
		got, ok := value.(time.Time)
		if !ok || !got.Equal(seen) {
			t.Fatalf("lastSeenAt for %s = %v (%T), want %v", id, value, value, seen)
		}
	}
	for _, id := range []string{carol.ID, erin.ID} {
		if _, ok := payloads[id][keyLastSeenAt]; ok {
			t.Fatalf("group-only recipient %s leaked lastSeenAt", id)
		}
	}
}

func TestBotPresenceNeverCarriesLastSeen(t *testing.T) {
	s := newTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	created, err := s.CreateBot(ctx, alice.ID, "weather_bot", "Weather")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreatePrivateChat(ctx, alice.ID, created.User.ID, true); err != nil {
		t.Fatal(err)
	}
	// Even a stray session row must not give a bot a last-seen instant.
	lastSeenFor(t, s, created.User.ID, time.Now().UTC().Add(-time.Hour))

	s.BroadcastUserStatus(ctx, created.User.ID, false)

	payloads, counts := presencePayloads(recorder)
	if counts[alice.ID] != 1 {
		t.Fatalf("owner got %d presence events, want one", counts[alice.ID])
	}
	if _, ok := payloads[alice.ID][keyLastSeenAt]; ok {
		t.Fatal("bot presence leaked lastSeenAt")
	}
}

func TestOnlinePresenceEventHasNoLastSeen(t *testing.T) {
	s := newTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	bob, err := s.repos.Users.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	lastSeenFor(t, s, bob.ID, time.Now().UTC().Add(-time.Hour))
	if _, err := s.CreatePrivateChat(ctx, alice.ID, bob.ID, false); err != nil {
		t.Fatal(err)
	}

	s.BroadcastUserStatus(ctx, bob.ID, true)

	payloads, _ := presencePayloads(recorder)
	if _, ok := payloads[alice.ID][keyLastSeenAt]; ok {
		t.Fatal("online presence event carries lastSeenAt")
	}
}

package service

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"
)

func TestPinChatAppearsInSyncAndUnpinClearsIt(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice := createChatListUser(t, s, "alice")
	bob := createChatListUser(t, s, "bob")

	chat, err := s.repos.Chats.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	if err := s.PinChat(ctx, chat.ID, alice.ID); err != nil {
		t.Fatalf("pin: %v", err)
	}

	pins, err := s.repos.Chats.PinnedChatsByUser(ctx, alice.ID)
	if err != nil {
		t.Fatal(err)
	}

	view := syncChatByID(t, s, alice.ID, chat.ID)
	if view.PinnedAt == nil {
		t.Fatal("pinnedAt is missing from the sync")
	}
	if !view.PinnedAt.Equal(pins[chat.ID]) {
		t.Fatalf("pinnedAt = %v, want %v", view.PinnedAt, pins[chat.ID])
	}

	// A pin is per user: the peer does not see it.
	if peer := syncChatByID(t, s, bob.ID, chat.ID); peer.PinnedAt != nil {
		t.Fatalf("the pin leaked to the peer: %v", peer.PinnedAt)
	}

	if err := s.UnpinChat(ctx, chat.ID, alice.ID); err != nil {
		t.Fatalf("unpin: %v", err)
	}
	if err := s.UnpinChat(ctx, chat.ID, alice.ID); err != nil {
		t.Fatalf("unpin must be idempotent: %v", err)
	}

	if view := syncChatByID(t, s, alice.ID, chat.ID); view.PinnedAt != nil {
		t.Fatalf("pinnedAt survived the unpin: %v", view.PinnedAt)
	}
}

func TestPinChatLimitAndMembership(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice := createChatListUser(t, s, "alice")
	bob := createChatListUser(t, s, "bob")
	carol := createChatListUser(t, s, "carol")

	chats := make([]string, 0, MaxPinnedChats+1)
	for i := range MaxPinnedChats + 1 {
		chat, err := s.repos.Chats.CreateGroupChat(ctx, fmt.Sprintf("group-%d", i), alice.ID, nil, "")
		if err != nil {
			t.Fatal(err)
		}
		chats = append(chats, chat.ID)
	}

	for _, chatID := range chats[:MaxPinnedChats] {
		if err := s.PinChat(ctx, chatID, alice.ID); err != nil {
			t.Fatalf("pin %s: %v", chatID, err)
		}
	}

	// Re-pinning an already pinned chat is a no-op, not an over-limit error.
	if err := s.PinChat(ctx, chats[0], alice.ID); err != nil {
		t.Fatalf("re-pin at the limit: %v", err)
	}

	err := s.PinChat(ctx, chats[MaxPinnedChats], alice.ID)
	if !errors.Is(err, ErrTooManyPinnedChats) {
		t.Fatalf("pin over the limit = %v, want ErrTooManyPinnedChats", err)
	}

	if err := s.UnpinChat(ctx, chats[0], alice.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.PinChat(ctx, chats[MaxPinnedChats], alice.ID); err != nil {
		t.Fatalf("pin after freeing a slot: %v", err)
	}

	// A chat the user is not a member of cannot be pinned.
	foreign, err := s.repos.Chats.CreateChat(ctx, bob.ID, carol.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.PinChat(ctx, foreign.ID, alice.ID); !errors.Is(err, ErrChatNotFound) {
		t.Fatalf("pin of a foreign chat = %v, want ErrChatNotFound", err)
	}
}

// A hidden private chat is absent from the caller's list, so it must not be
// pinnable: the pin would take one of the five slots invisibly.
func TestPinChatRejectsHiddenChat(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice := createChatListUser(t, s, "alice")
	bob := createChatListUser(t, s, "bob")

	chat, err := s.repos.Chats.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	if err := s.DeleteChatForUser(ctx, chat.ID, alice.ID); err != nil {
		t.Fatalf("hide the chat: %v", err)
	}

	if err := s.PinChat(ctx, chat.ID, alice.ID); !errors.Is(err, ErrChatNotFound) {
		t.Fatalf("pin of a hidden chat = %v, want ErrChatNotFound", err)
	}

	count, err := s.repos.Chats.CountPinnedChats(ctx, alice.ID)
	if err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("a hidden chat took a pin slot: %d", count)
	}
}

func TestPinChatKeepsThePinInstant(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice := createChatListUser(t, s, "alice")
	bob := createChatListUser(t, s, "bob")

	chat, err := s.repos.Chats.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	if err := s.PinChat(ctx, chat.ID, alice.ID); err != nil {
		t.Fatal(err)
	}
	first := syncChatByID(t, s, alice.ID, chat.ID)
	if first.PinnedAt == nil {
		t.Fatal("pinnedAt is missing")
	}

	// A repeated request must not reorder the pinned list.
	time.Sleep(time.Millisecond)

	if err := s.PinChat(ctx, chat.ID, alice.ID); err != nil {
		t.Fatal(err)
	}
	second := syncChatByID(t, s, alice.ID, chat.ID)
	if second.PinnedAt == nil || !second.PinnedAt.Equal(*first.PinnedAt) {
		t.Fatalf("a repeated pin moved the instant: %v -> %v", first.PinnedAt, second.PinnedAt)
	}
}

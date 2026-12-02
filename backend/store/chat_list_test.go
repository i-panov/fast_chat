package store

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	"fast_chat/model"
)

func TestLastMessagesAndUnreadCounts(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	alice := createTestUser(t, s, "alice")
	bob := createTestUser(t, s, "bob")

	chat, err := s.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	// A freshly created chat is fully read for both members.
	counts, err := s.UnreadCountsByChats(ctx, alice.ID, []string{chat.ID})
	if err != nil {
		t.Fatal(err)
	}
	if counts[chat.ID] != 0 {
		t.Fatalf("unread in a new chat = %d, want 0", counts[chat.ID])
	}

	first, _, err := s.AddMessage(ctx, chat.ID, "", bob.ID, bob.Username, "hello", "m1", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}

	counts, err = s.UnreadCountsByChats(ctx, alice.ID, []string{chat.ID})
	if err != nil {
		t.Fatal(err)
	}
	if counts[chat.ID] != 1 {
		t.Fatalf("unread after one message = %d, want 1", counts[chat.ID])
	}

	// The sender does not have unread messages of their own.
	counts, err = s.UnreadCountsByChats(ctx, bob.ID, []string{chat.ID})
	if err != nil {
		t.Fatal(err)
	}
	if counts[chat.ID] != 0 {
		t.Fatalf("unread for the sender = %d, want 0", counts[chat.ID])
	}

	last, err := s.LastMessagesByChats(ctx, []string{chat.ID})
	if err != nil {
		t.Fatal(err)
	}
	if got := last[chat.ID]; got.ID != first.ID || got.Text != "hello" {
		t.Fatalf("last message = %+v, want %q", got, "hello")
	}

	// A thread reply is still a message of the chat: it moves the preview and
	// the unread counter together.
	thread, err := s.CreateThread(ctx, chat.ID, first.ID, first.Text, first.FromNick)
	if err != nil {
		t.Fatal(err)
	}
	reply, _, err := s.AddMessage(ctx, chat.ID, thread.ID, bob.ID, bob.Username, "in a thread", "m2", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}

	last, err = s.LastMessagesByChats(ctx, []string{chat.ID})
	if err != nil {
		t.Fatal(err)
	}
	if got := last[chat.ID]; got.ID != reply.ID {
		t.Fatalf("last message = %q, want the thread reply %q", got.ID, reply.ID)
	}

	// A newer chat-level message wins.
	second, _, err := s.AddMessage(ctx, chat.ID, "", bob.ID, bob.Username, "later", "m3", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}
	last, err = s.LastMessagesByChats(ctx, []string{chat.ID})
	if err != nil {
		t.Fatal(err)
	}
	if got := last[chat.ID]; got.ID != second.ID {
		t.Fatalf("last message = %q, want %q", got.ID, second.ID)
	}

	// Reading up to the newest message clears the counter.
	if err := s.SetChatLastRead(ctx, chat.ID, alice.ID, second.CreatedAt); err != nil {
		t.Fatal(err)
	}
	counts, err = s.UnreadCountsByChats(ctx, alice.ID, []string{chat.ID})
	if err != nil {
		t.Fatal(err)
	}
	if counts[chat.ID] != 0 {
		t.Fatalf("unread after the read mark = %d, want 0", counts[chat.ID])
	}

	// The mark never moves backwards.
	if err := s.SetChatLastRead(ctx, chat.ID, alice.ID, time.Now().UTC().Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	counts, err = s.UnreadCountsByChats(ctx, alice.ID, []string{chat.ID})
	if err != nil {
		t.Fatal(err)
	}
	if counts[chat.ID] != 0 {
		t.Fatalf("a stale read mark reopened unread messages: %d", counts[chat.ID])
	}
}

func TestUnreadCountsSkipNilLastReadAt(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	alice := createTestUser(t, s, "alice")
	bob := createTestUser(t, s, "bob")

	chat, err := s.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	if _, _, err := s.AddMessage(ctx, chat.ID, "", bob.ID, bob.Username, "old", "m1", "", nil, false, ""); err != nil {
		t.Fatal(err)
	}

	// A row written before the read mark existed reports zero, not the whole
	// history.
	if err := s.DB().Model(&ChatMember{}).
		Where("chat_id = ? AND user_id = ?", chat.ID, alice.ID).
		Update("last_read_at", nil).Error; err != nil {
		t.Fatal(err)
	}

	counts, err := s.UnreadCountsByChats(ctx, alice.ID, []string{chat.ID})
	if err != nil {
		t.Fatal(err)
	}
	if counts[chat.ID] != 0 {
		t.Fatalf("unread with a nil read mark = %d, want 0", counts[chat.ID])
	}
}

// A member added by the federation catch-up must start with a read marker, not
// NULL: a NULL row reports zero unread forever, so the new member would never
// see a badge for messages that arrive afterwards.
func TestReplaceChatMembersSetsLastReadAt(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	alice := createTestUser(t, s, "alice")
	bob := createTestUser(t, s, "bob")

	chat, err := s.CreateGroupChat(ctx, "G", alice.ID, nil, "")
	if err != nil {
		t.Fatal(err)
	}

	if err := s.ReplaceChatMembers(ctx, chat.ID, []string{alice.ID, bob.ID}); err != nil {
		t.Fatalf("replace members: %v", err)
	}

	if _, _, err := s.AddMessage(ctx, chat.ID, "", alice.ID, alice.Username, "hello", "m1", "", nil, false, ""); err != nil {
		t.Fatal(err)
	}

	counts, err := s.UnreadCountsByChats(ctx, bob.ID, []string{chat.ID})
	if err != nil {
		t.Fatal(err)
	}
	if counts[chat.ID] != 1 {
		t.Fatalf("unread for a catch-up-added member = %d, want 1", counts[chat.ID])
	}
}

// Two concurrent pins at count=limit-1 must not both succeed: the count and the
// insert share one write transaction.
func TestPinChatLimitedConcurrent(t *testing.T) {
	s := initTestDB(t)
	ctx := context.Background()

	alice := createTestUser(t, s, "alice")

	chats := make([]string, 0, 6)
	for i := range 6 {
		chat, err := s.CreateGroupChat(ctx, fmt.Sprintf("group-%d", i), alice.ID, nil, "")
		if err != nil {
			t.Fatal(err)
		}
		chats = append(chats, chat.ID)
	}

	for _, chatID := range chats[:4] {
		if err := s.PinChat(ctx, alice.ID, chatID); err != nil {
			t.Fatal(err)
		}
	}

	type result struct {
		pinned bool
		err    error
	}

	start := make(chan struct{})
	results := make(chan result, 2)

	var wg sync.WaitGroup

	for i := range 2 {
		wg.Add(1)

		go func(idx int) {
			defer wg.Done()

			<-start

			pinned, err := s.PinChatLimited(ctx, alice.ID, chats[4+idx], 5)
			results <- result{pinned: pinned, err: err}
		}(i)
	}

	close(start)
	wg.Wait()
	close(results)

	successes, limited := 0, 0

	for res := range results {
		if res.err != nil {
			t.Fatalf("pin: %v", res.err)
		}

		if res.pinned {
			successes++
		} else {
			limited++
		}
	}

	if successes != 1 || limited != 1 {
		t.Fatalf("concurrent pins = %d success, %d limited; want 1 and 1", successes, limited)
	}

	var count int64
	if err := s.DB().Model(&model.PinnedChat{}).Where("user_id = ?", alice.ID).Count(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 5 {
		t.Fatalf("pin rows = %d, want 5", count)
	}
}

// The chat list preview must not load the ciphertext payload: the column is
// large and never rendered.
func TestLastMessagesDoesNotLoadEncryptedPayload(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	alice := createTestUser(t, s, "alice")
	bob := createTestUser(t, s, "bob")

	chat, err := s.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	if _, _, err := s.AddMessage(ctx, chat.ID, "", bob.ID, bob.Username, "secret", "m1", "", nil, true, "ciphertext-payload"); err != nil {
		t.Fatal(err)
	}

	last, err := s.LastMessagesByChats(ctx, []string{chat.ID})
	if err != nil {
		t.Fatal(err)
	}

	got := last[chat.ID]
	if got == nil {
		t.Fatal("last message is missing")
	}
	if got.EncryptedPayload != "" {
		t.Fatalf("encrypted payload was loaded into the preview: %q", got.EncryptedPayload)
	}
}

func TestPinnedChatsPerUser(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	alice := createTestUser(t, s, "alice")
	bob := createTestUser(t, s, "bob")

	first, err := s.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.CreateGroupChat(ctx, "group", alice.ID, nil, "")
	if err != nil {
		t.Fatal(err)
	}

	if err := s.PinChat(ctx, alice.ID, first.ID); err != nil {
		t.Fatal(err)
	}
	firstPinnedAt, err := s.PinnedChatsByUser(ctx, alice.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := firstPinnedAt[first.ID]; !ok {
		t.Fatalf("pinned chats = %v, want %q", firstPinnedAt, first.ID)
	}

	// A repeated pin keeps the original instant.
	if err := s.PinChat(ctx, alice.ID, first.ID); err != nil {
		t.Fatal(err)
	}
	afterRepeat, err := s.PinnedChatsByUser(ctx, alice.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !afterRepeat[first.ID].Equal(firstPinnedAt[first.ID]) {
		t.Fatalf("a repeated pin moved the instant: %v -> %v", firstPinnedAt[first.ID], afterRepeat[first.ID])
	}

	if err := s.PinChat(ctx, alice.ID, second.ID); err != nil {
		t.Fatal(err)
	}
	count, err := s.CountPinnedChats(ctx, alice.ID)
	if err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("pinned count = %d, want 2", count)
	}

	// Pins are per user.
	if pins, err := s.PinnedChatsByUser(ctx, bob.ID); err != nil {
		t.Fatal(err)
	} else if len(pins) != 0 {
		t.Fatalf("bob sees pins of alice: %v", pins)
	}

	if err := s.UnpinChat(ctx, alice.ID, first.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.UnpinChat(ctx, alice.ID, first.ID); err != nil {
		t.Fatalf("unpin is not idempotent: %v", err)
	}

	pins, err := s.PinnedChatsByUser(ctx, alice.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := pins[first.ID]; ok {
		t.Fatalf("chat stayed pinned: %v", pins)
	}

	var stale int64
	if err := s.DB().Model(&model.PinnedChat{}).Where("user_id = ?", alice.ID).Count(&stale).Error; err != nil {
		t.Fatal(err)
	}
	if stale != 1 {
		t.Fatalf("pin rows = %d, want only the second chat", stale)
	}

	// Hiding a private chat drops its pin: the chat disappears from the list
	// and must not keep occupying a slot of the pin limit.
	if err := s.PinChat(ctx, alice.ID, first.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.HideChatForUser(ctx, first.ID, alice.ID); err != nil {
		t.Fatal(err)
	}
	count, err = s.CountPinnedChats(ctx, alice.ID)
	if err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("pinned count after hiding a chat = %d, want 1", count)
	}
}

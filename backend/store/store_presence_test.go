package store

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"fast_chat/model"
)

func TestAddConnectionMultiple(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")

	s.AddConnectionForSession(testAlice, "")
	s.AddConnectionForSession(testAlice, "")
	s.RemoveConnectionForSession(testAlice, "")

	if !s.IsOnline(testAlice) {
		t.Error("expected user to stay online after one RemoveConnection (still one left)")
	}

	s.RemoveConnectionForSession(testAlice, "")

	if s.IsOnline(testAlice) {
		t.Error("expected user to be offline after all connections removed")
	}
}

func TestSessionPresenceIsIndependentOfUserPresence(t *testing.T) {
	s := newTestStore(t)
	s.AddConnectionForSession(testAlice, "s1")
	s.AddConnectionForSession(testAlice, "s2")

	if !s.IsOnline(testAlice) {
		t.Fatal("user must be online")
	}
	if !s.IsSessionOnline("s1") || !s.IsSessionOnline("s2") {
		t.Fatal("both sessions must be online")
	}

	s.RemoveConnectionForSession(testAlice, "s1")
	if s.IsSessionOnline("s1") {
		t.Fatal("s1 must be offline")
	}
	if !s.IsSessionOnline("s2") || !s.IsOnline(testAlice) {
		t.Fatal("s2 and the user must stay online")
	}
}

// A session may hold several connections (one per browser tab). Removing one
// of them has to release a single connection, not clear the whole session
// while another connection of the same session is still alive.

// A session may hold several connections (one per browser tab). Removing one
// of them has to release a single connection, not clear the whole session
// while another connection of the same session is still alive.
func TestRemoveConnectionForSessionKeepsOtherConnection(t *testing.T) {
	s := newTestStore(t)
	s.AddConnectionForSession(testAlice, "s1")
	s.AddConnectionForSession(testAlice, "s1")

	s.RemoveConnectionForSession(testAlice, "s1")

	if !s.IsSessionOnline("s1") || !s.IsOnline(testAlice) {
		t.Fatal("s1 and the user must stay online while one connection is left")
	}

	s.RemoveConnectionForSession(testAlice, "s1")

	if s.IsSessionOnline("s1") || s.IsOnline(testAlice) {
		t.Fatal("s1 and the user must be offline after the last connection")
	}
}

func TestOfflineSince(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")

	// A user that did not connect is not offline: the zero time says
	// nothing about it.
	if since := s.OfflineSince(testAlice); !since.IsZero() {
		t.Fatalf("offlineSince = %v, want the zero time", since)
	}

	s.AddConnectionForSession(testAlice, "")
	s.AddConnectionForSession(testAlice, "")
	s.RemoveConnectionForSession(testAlice, "")

	// One connection is left: the user is still online.
	if since := s.OfflineSince(testAlice); !since.IsZero() {
		t.Fatalf("offlineSince = %v with a connection left, want the zero time", since)
	}

	before := time.Now()
	s.RemoveConnectionForSession(testAlice, "")

	since := s.OfflineSince(testAlice)
	if since.IsZero() || since.Before(before) {
		t.Fatalf("offlineSince = %v, want the time the user went offline", since)
	}

	s.AddConnectionForSession(testAlice, "")

	if since := s.OfflineSince(testAlice); !since.IsZero() {
		t.Fatalf("offlineSince = %v after reconnecting, want the zero time", since)
	}
}

func TestGetMessageValue(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")
	s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "Hello", "msg-1", "", nil, false, "")

	msg1, err := s.GetMessage(context.Background(), chat.ID, "msg-1")
	if err != nil {
		t.Fatal(err)
	}

	msg2, err := s.GetMessage(context.Background(), chat.ID, "msg-1")
	if err != nil {
		t.Fatal(err)
	}

	msg1.Text = "modified"
	if msg2.Text == "modified" {
		t.Error("GetMessage should return a copy, modifications to one should not affect the other")
	}
}

func TestGetThreadValue(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")
	s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "Parent", "parent-1", "", nil, false, "")
	s.CreateThread(context.Background(), chat.ID, "parent-1", "Parent", "alice")

	threads := s.GetThreadsForChat(context.Background(), chat.ID)
	thread1, _ := s.GetThread(context.Background(), threads[0].ID)
	thread2, _ := s.GetThread(context.Background(), threads[0].ID)

	thread1.ChatID = "modified"
	if thread2.ChatID == "modified" {
		t.Error("GetThread should return a copy")
	}
}

func TestAddRawMessageIsIdempotent(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")

	msg := &model.Message{
		ID:     "dup-1",
		ChatID: chat.ID,
		FromID: testBob,
		Text:   "original",
	}

	if err := s.AddRawMessage(context.Background(), msg); err != nil {
		t.Fatalf("first insert: %v", err)
	}

	// A federated retry with the same ID should not error.
	msg.Text = "replay"
	if err := s.AddRawMessage(context.Background(), msg); err != nil {
		t.Fatalf("second insert (replay): %v", err)
	}

	msgs, _, _ := s.GetMessagesPaginated(context.Background(), chat.ID, 100, "")
	if len(msgs) != 1 {
		t.Fatalf("expected 1 message after replay, got %d", len(msgs))
	}
	if msgs[0].Text != "original" {
		t.Errorf("replay overwrote original text: %q", msgs[0].Text)
	}
}

func TestSearchUsersOnlineState(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")

	if s.IsOnline(testAlice) {
		t.Fatal("alice should start offline")
	}

	s.AddConnectionForSession(testAlice, "")

	results := s.SearchUsers(context.Background(), "ali", "")
	if len(results) != 1 {
		t.Fatalf("expected 1 result, got %d", len(results))
	}
	if !results[0].Online {
		t.Error("expected alice to appear online in search results")
	}

	results = s.SearchUsers(context.Background(), "bob", "")
	if len(results) != 1 {
		t.Fatalf("expected 1 bob result, got %d", len(results))
	}
	if results[0].Online {
		t.Error("bob has no connection, must be offline")
	}
}

func TestGetMessageFilesBatch(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")

	m1, _, _ := s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "with file 1", "m-1", "", nil, false, "")
	m2, _, _ := s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "with two files", "m-2", "", nil, false, "")
	m3, _, _ := s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "no file", "m-3", "", nil, false, "")

	f1, _ := s.SaveFile(context.Background(), "h1", "text/plain", 10, "a.txt", "a.txt", "alice:local")
	f2, _ := s.SaveFile(context.Background(), "h2", "text/plain", 20, "b.txt", "b.txt", "alice:local")

	if err := s.AddMessageFiles(context.Background(), m1.ID, []string{f1.ID}); err != nil {
		t.Fatal(err)
	}
	if err := s.AddMessageFiles(context.Background(), m2.ID, []string{f1.ID, f2.ID}); err != nil {
		t.Fatal(err)
	}

	files, err := s.GetMessageFilesBatch(context.Background(), []string{m1.ID, m2.ID, m3.ID})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if got := len(files[m1.ID]); got != 1 {
		t.Errorf("m1: expected 1 file, got %d", got)
	}
	if got := len(files[m2.ID]); got != 2 {
		t.Errorf("m2: expected 2 files, got %d", got)
	}
	if _, ok := files[m3.ID]; ok {
		t.Errorf("m3 should not have any files entry, got %v", files[m3.ID])
	}
}

func TestGetMessageFilesBatchEmpty(t *testing.T) {
	s := newTestStore(t)

	files, err := s.GetMessageFilesBatch(context.Background(), nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(files) != 0 {
		t.Errorf("expected empty map, got %d entries", len(files))
	}
}

func TestGetUsersByIDs(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	createTestUser(t, s, "carol")

	got := s.GetUsersByIDs(context.Background(), []string{testAlice, testBob, "nonexistent"})
	if got[testAlice] != "alice" {
		t.Errorf("alice: got %q, want %q", got[testAlice], "alice")
	}
	if got[testBob] != "bob" {
		t.Errorf("bob: got %q, want %q", got[testBob], "bob")
	}
	if _, ok := got["nonexistent"]; ok {
		t.Error("nonexistent id should not be in the map")
	}
}

func TestGetUsersByIDsEmpty(t *testing.T) {
	s := newTestStore(t)

	got := s.GetUsersByIDs(context.Background(), nil)
	if got == nil {
		t.Error("expected non-nil map")
	}
	if len(got) != 0 {
		t.Errorf("expected empty map, got %d entries", len(got))
	}
}

// TestDeleteChatHandlesMoreMessagesThanSQLiteHasVariables covers both statements
// in the tombstone write for a large chat. The rows went out in one bulk insert
// binding three columns each, and the driver rejects a statement past 32766
// parameters — about 10900 messages for the insert, and 32766 for the IN list
// that clears the file links. The failure came from inside the transaction, so
// nothing was deleted and the chat could never be deleted at all, only retried
// into the same error.
//
// The count is set above both ceilings rather than just the first one, so a
// change that fixes only the insert still fails here.

// TestDeleteChatHandlesMoreMessagesThanSQLiteHasVariables covers both statements
// in the tombstone write for a large chat. The rows went out in one bulk insert
// binding three columns each, and the driver rejects a statement past 32766
// parameters — about 10900 messages for the insert, and 32766 for the IN list
// that clears the file links. The failure came from inside the transaction, so
// nothing was deleted and the chat could never be deleted at all, only retried
// into the same error.
//
// The count is set above both ceilings rather than just the first one, so a
// change that fixes only the insert still fails here.
func TestDeleteChatHandlesMoreMessagesThanSQLiteHasVariables(t *testing.T) {
	const messageCount = 34000

	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")

	ctx := context.Background()
	chat, err := s.CreateGroupChat(ctx, "big", testAlice, []string{testBob}, "")
	if err != nil {
		t.Fatal(err)
	}

	// Inserted directly and in batches: the point is the size of the chat, not
	// how the rows arrived.
	for start := 0; start < messageCount; start += 500 {
		rows := make([]model.Message, 0, 500)

		for i := start; i < start+500 && i < messageCount; i++ {
			rows = append(rows, model.Message{
				ID:        fmt.Sprintf("big-%d", i),
				ChatID:    chat.ID,
				FromID:    testAlice,
				FromNick:  "alice",
				Text:      "x",
				CreatedAt: time.Now().UTC(),
			})
		}

		if err := s.db.CreateInBatches(rows, 500).Error; err != nil {
			t.Fatalf("seeding message %d: %v", start, err)
		}
	}

	if err := s.DeleteChat(ctx, chat.ID); err != nil {
		t.Fatalf("DeleteChat on a chat with %d messages: %v", messageCount, err)
	}

	if _, ok := s.GetChat(ctx, chat.ID); ok {
		t.Error("the chat survived deletion")
	}

	var remaining int64
	if err := s.db.Model(&model.Message{}).Where("chat_id = ?", chat.ID).Count(&remaining).Error; err != nil {
		t.Fatal(err)
	}

	if remaining != 0 {
		t.Errorf("%d messages survived", remaining)
	}

	// A tombstone per message, so the federated peers that had already seen
	// them do not resync them.
	var tombstones int64
	if err := s.db.Model(&model.DeletedMessage{}).Where("chat_id = ?", chat.ID).Count(&tombstones).Error; err != nil {
		t.Fatal(err)
	}

	if tombstones != messageCount {
		t.Errorf("tombstones = %d, want %d", tombstones, messageCount)
	}
}

// A member that was removed has to learn about it through the sync delta:
// without a tombstone the chat would stay in the local list forever.

// A member that was removed has to learn about it through the sync delta:
// without a tombstone the chat would stay in the local list forever.
func TestRemoveChatMemberLeavesATombstone(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")

	chat, _ := s.CreateGroupChat(context.Background(), "G", testAlice, []string{testBob}, "")

	if err := s.RemoveChatMember(context.Background(), chat.ID, testBob); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	tombs, err := s.DeletedChatsSince(context.Background(), testBob, time.Now().UTC().Add(-time.Hour), "", 0)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(tombs.Rows) != 1 || tombs.Rows[0].ChatID != chat.ID {
		t.Fatalf("expected a tombstone for the removed member, got %+v", tombs)
	}

	// The other members keep the chat.
	if tombs, err := s.DeletedChatsSince(context.Background(), testAlice, time.Now().UTC().Add(-time.Hour), "", 0); err != nil {
		t.Fatalf("unexpected error: %v", err)
	} else if len(tombs.Rows) != 0 {
		t.Fatalf("expected no tombstone for a member that stayed, got %+v", tombs)
	}
}

// A member that leaves and comes back leaves a fresh tombstone: the second
// removal has to reach a client whose cursor is past the first one.

// A member that leaves and comes back leaves a fresh tombstone: the second
// removal has to reach a client whose cursor is past the first one.
func TestRemoveChatMemberRefreshesTheTombstone(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")

	chat, _ := s.CreateGroupChat(context.Background(), "G", testAlice, []string{testBob}, "")

	if err := s.RemoveChatMember(context.Background(), chat.ID, testBob); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	first, err := s.DeletedChatsSince(context.Background(), testBob, time.Now().UTC().Add(-time.Hour), "", 0)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(first.Rows) != 1 {
		t.Fatalf("expected a tombstone, got %+v", first)
	}

	if err := s.AddChatMember(context.Background(), chat.ID, testBob, 100); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if err := s.RemoveChatMember(context.Background(), chat.ID, testBob); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	second, err := s.DeletedChatsSince(context.Background(), testBob, first.Rows[0].DeletedAt, "", 0)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(second.Rows) != 1 {
		t.Fatalf("expected a fresh tombstone, got %+v", second)
	}
}

// The federation replaces the membership of a chat when the peer reports a
// change. A member that is dropped has to leave a tombstone, the same way a
// local removal does: without it the chat would stay in the local list of
// the removed member forever.

// The federation replaces the membership of a chat when the peer reports a
// change. A member that is dropped has to leave a tombstone, the same way a
// local removal does: without it the chat would stay in the local list of
// the removed member forever.
func TestReplaceChatMembersLeavesATombstone(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")

	chat, _ := s.CreateGroupChat(context.Background(), "G", testAlice, []string{testBob}, "")

	if err := s.ReplaceChatMembers(context.Background(), chat.ID, []string{testAlice}); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	got, _ := s.GetChat(context.Background(), chat.ID)
	if len(got.Members) != 1 || got.Members[0] != testAlice {
		t.Fatalf("members = %v, want only alice", got.Members)
	}

	tombs, err := s.DeletedChatsSince(context.Background(), testBob, time.Now().UTC().Add(-time.Hour), "", 0)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(tombs.Rows) != 1 || tombs.Rows[0].ChatID != chat.ID {
		t.Fatalf("expected a tombstone for the removed member, got %+v", tombs)
	}
}

func TestMessagesChangedSincePages(t *testing.T) {
	s := newTestStore(t)

	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")
	for _, text := range []string{"one", "two", "three"} {
		if _, _, err := s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", text, "", "", nil, false, ""); err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
	}

	since := time.Now().UTC().Add(-time.Hour)

	page1, err := s.MessagesChangedSince(context.Background(), []string{chat.ID}, since, "", 2)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(page1.Rows) != 2 || !page1.HasMore {
		t.Fatalf("page1 = %d msgs, hasMore=%v, want 2/true", len(page1.Rows), page1.HasMore)
	}

	// The keyset cursor (time, id) resumes strictly past the page: no row
	// repeats and none is skipped, even with identical timestamps.
	page2, err := s.MessagesChangedSince(context.Background(), []string{chat.ID}, page1.NextSince, page1.NextID, 2)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	seen := map[string]bool{}
	for _, m := range append(page1.Rows, page2.Rows...) {
		seen[m.ID] = true
	}
	if len(seen) != 3 {
		t.Fatalf("union of pages = %d messages, want 3", len(seen))
	}

	// An exactly-full tail page takes one more round trip to terminate.
	page3, err := s.MessagesChangedSince(context.Background(), []string{chat.ID}, page2.NextSince, page2.NextID, 2)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(page3.Rows) != 0 || page3.HasMore {
		t.Fatalf("tail page = %d msgs, hasMore=%v, want 0/false", len(page3.Rows), page3.HasMore)
	}
}

func TestMessageFileLinksRejectGhostMessage(t *testing.T) {
	s := newTestStore(t)

	createTestUser(t, s, "alice")
	f1, _ := s.SaveFile(context.Background(), "ghosthash1", "image/png", 100, "a.png", "a.png", "alice:local")

	if err := s.AddMessageFiles(context.Background(), "no-such-message", []string{f1.ID}); !errors.Is(err, ErrMessageNotFound) {
		t.Fatalf("AddMessageFiles ghost: err = %v, want ErrMessageNotFound", err)
	}

	if err := s.SetMessageFiles(context.Background(), "no-such-message", []string{f1.ID}); !errors.Is(err, ErrMessageNotFound) {
		t.Fatalf("SetMessageFiles ghost: err = %v, want ErrMessageNotFound", err)
	}
}

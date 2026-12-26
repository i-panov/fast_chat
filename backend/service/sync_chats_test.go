package service

import (
	"context"
	"testing"
	"time"

	"fast_chat/model"
)

// The sync carries the whole list of the user's chats. A chat the user joined
// while offline, a renamed group and a changed membership are all invisible
// to a "changed since" query, because the chat itself was created long ago.
func TestSyncReturnsTheWholeChatList(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	bob, err := s.repos.Users.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	chat, err := s.repos.Chats.CreateGroupChat(ctx, "Old name", alice.ID, []string{bob.ID}, "")
	if err != nil {
		t.Fatal(err)
	}

	// The group was renamed and bob joined after the last sync.
	if _, err := s.repos.Chats.UpdateChatName(ctx, chat.ID, "New name"); err != nil {
		t.Fatal(err)
	}

	if err := s.repos.Chats.AddChatMember(ctx, chat.ID, "carol:localhost:8080", 100); err != nil {
		t.Fatal(err)
	}

	resp, err := s.Sync(ctx, alice.ID, time.Now().UTC().Add(-time.Hour), "", 0)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	var found *SyncChatDTO

	for i := range resp.Chats {
		if resp.Chats[i].ID == chat.ID {
			found = &resp.Chats[i]
		}
	}

	if found == nil {
		t.Fatalf("the group is missing from the sync: %+v", resp.Chats)
	}

	if found.Name != "New name" {
		t.Errorf("chat name = %q, want %q", found.Name, "New name")
	}

	if len(found.Members) != 3 {
		t.Errorf("members = %v, want three", found.Members)
	}
}

// A member that was removed while offline learns about it through the
// tombstones of the delta.
func TestSyncReportsRemovedChats(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	bob, err := s.repos.Users.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	chat, err := s.repos.Chats.CreateGroupChat(ctx, "G", alice.ID, []string{bob.ID}, "")
	if err != nil {
		t.Fatal(err)
	}

	if err := s.repos.Chats.RemoveChatMember(ctx, chat.ID, bob.ID); err != nil {
		t.Fatal(err)
	}

	resp, err := s.Sync(ctx, bob.ID, time.Now().UTC().Add(-time.Hour), "", 0)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if len(resp.DeletedChats) != 1 || resp.DeletedChats[0].ChatID != chat.ID {
		t.Fatalf("expected the removed chat to be reported, got %+v", resp.DeletedChats)
	}

	for _, c := range resp.Chats {
		if c.ID == chat.ID {
			t.Fatalf("the removed chat is still in the chat list: %+v", resp.Chats)
		}
	}
}

// The messages of the threads travel in their own list: they live in their
// own store on the client, and a single list would put every thread message
// back into the chat feed.
func TestSyncReturnsTheThreadMessages(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	bob, err := s.repos.Users.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	chat, err := s.repos.Chats.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	parent, _, err := s.repos.Messages.AddMessage(ctx, chat.ID, "", alice.ID, "alice", "parent", "", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}

	thread, err := s.repos.Threads.CreateThread(ctx, chat.ID, parent.ID, parent.Text, parent.FromNick)
	if err != nil {
		t.Fatal(err)
	}

	if _, _, err := s.repos.Messages.AddMessage(ctx, chat.ID, thread.ID, bob.ID, "bob", "in the thread", "", "", nil, false, ""); err != nil {
		t.Fatal(err)
	}

	resp, err := s.Sync(ctx, alice.ID, time.Now().UTC().Add(-time.Hour), "", 0)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if len(resp.Messages) != 1 || resp.Messages[0].Text != "parent" {
		t.Fatalf("expected the chat message in the chat list, got %+v", resp.Messages)
	}

	if len(resp.ThreadMessages) != 1 {
		t.Fatalf("expected one thread message, got %+v", resp.ThreadMessages)
	}

	if resp.ThreadMessages[0].Text != "in the thread" {
		t.Errorf("thread message = %q, want %q", resp.ThreadMessages[0].Text, "in the thread")
	}

	if resp.ThreadMessages[0].ThreadID != thread.ID {
		t.Errorf("thread id = %q, want %q", resp.ThreadMessages[0].ThreadID, thread.ID)
	}
}

func createChatListUser(t *testing.T, s *Service, nick string) *model.User {
	t.Helper()

	user, err := s.repos.Users.CreateUser(
		context.Background(), nick+"@test.local", nick, "localhost:8080", time.Hour,
	)
	if err != nil {
		t.Fatal(err)
	}

	return user
}

func syncChatByID(t *testing.T, s *Service, userID, chatID string) *SyncChatDTO {
	t.Helper()

	resp, err := s.Sync(context.Background(), userID, time.Now().UTC().Add(-time.Hour), "", 0)
	if err != nil {
		t.Fatalf("sync: %v", err)
	}

	for i := range resp.Chats {
		if resp.Chats[i].ID == chatID {
			return &resp.Chats[i]
		}
	}

	t.Fatalf("chat %q is missing from the sync: %+v", chatID, resp.Chats)

	return nil
}

// The chat list carries the last message and the unread counter of the
// requesting user. Encrypted text never leaves the server: only the client can
// decrypt it.
func TestSyncCarriesLastMessageUnreadAndKind(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice := createChatListUser(t, s, "alice")
	bob := createChatListUser(t, s, "bob")

	chat, err := s.repos.Chats.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	if view := syncChatByID(t, s, alice.ID, chat.ID); view.UnreadCount != 0 || view.LastMessage != nil {
		t.Fatalf("a new chat has state: %+v", view)
	}

	msg, _, err := s.repos.Messages.AddMessage(ctx, chat.ID, "", bob.ID, bob.Username, "hello", "m1", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}

	view := syncChatByID(t, s, alice.ID, chat.ID)
	if view.UnreadCount != 1 {
		t.Fatalf("unread = %d, want 1", view.UnreadCount)
	}
	if view.LastMessage == nil {
		t.Fatal("last message is missing")
	}
	if view.LastMessage.ID != msg.ID || view.LastMessage.Text != "hello" || view.LastMessage.Kind != "text" {
		t.Fatalf("last message = %+v", view.LastMessage)
	}

	if err := s.MarkMessagesRead(ctx, chat.ID, alice.ID, []string{msg.ID}); err != nil {
		t.Fatal(err)
	}
	if view := syncChatByID(t, s, alice.ID, chat.ID); view.UnreadCount != 0 {
		t.Fatalf("unread after mark-read = %d, want 0", view.UnreadCount)
	}

	// Location wins over every file and the text body.
	if _, _, err := s.repos.Messages.AddMessage(
		ctx, chat.ID, "", bob.ID, bob.Username, "", "m2", "",
		&model.Location{Lat: 1, Lng: 2}, false, "",
	); err != nil {
		t.Fatal(err)
	}
	if view := syncChatByID(t, s, alice.ID, chat.ID); view.LastMessage.Kind != "location" {
		t.Fatalf("location kind = %q", view.LastMessage.Kind)
	}

	// An encrypted message carries no text to the list; the client fills it
	// from its own copy.
	if _, _, err := s.repos.Messages.AddMessage(
		ctx, chat.ID, "", bob.ID, bob.Username, "secret", "m3", "",
		nil, true, "ciphertext",
	); err != nil {
		t.Fatal(err)
	}
	view = syncChatByID(t, s, alice.ID, chat.ID)
	if !view.LastMessage.Encrypted || view.LastMessage.Text != "" {
		t.Fatalf("encrypted last message = %+v, want empty text", view.LastMessage)
	}

	// A file message is classified by the first attachment.
	file, err := s.repos.Files.SaveFile(ctx, "hash-1", "image/png", 3, "photo.png", "stored.png", bob.ID)
	if err != nil {
		t.Fatal(err)
	}
	photo, _, err := s.repos.Messages.AddMessage(ctx, chat.ID, "", bob.ID, bob.Username, "", "m4", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Messages.SetMessageFiles(ctx, photo.ID, []string{file.ID}); err != nil {
		t.Fatal(err)
	}
	if view := syncChatByID(t, s, alice.ID, chat.ID); view.LastMessage.Kind != "photo" {
		t.Fatalf("file kind = %q, want photo", view.LastMessage.Kind)
	}
}

// Reading only an older message must not mark a newer one read: the chat mark
// moves to the newest message actually read, not to the request time. An
// unknown id must not clear the badge either.
func TestMarkMessagesReadUsesTheNewestMessageRead(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice := createChatListUser(t, s, "alice")
	bob := createChatListUser(t, s, "bob")

	chat, err := s.repos.Chats.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	first, _, err := s.repos.Messages.AddMessage(ctx, chat.ID, "", bob.ID, bob.Username, "old", "m1", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}

	// A message that arrives after the read request would be counted read if
	// the mark moved to now.
	time.Sleep(time.Millisecond)

	if _, _, err := s.repos.Messages.AddMessage(ctx, chat.ID, "", bob.ID, bob.Username, "new", "m2", "", nil, false, ""); err != nil {
		t.Fatal(err)
	}

	if err := s.MarkMessagesRead(ctx, chat.ID, alice.ID, []string{first.ID}); err != nil {
		t.Fatal(err)
	}

	if view := syncChatByID(t, s, alice.ID, chat.ID); view.UnreadCount != 1 {
		t.Fatalf("unread after reading only the old message = %d, want 1", view.UnreadCount)
	}

	// A request that reads nothing must leave the badge alone.
	if err := s.MarkMessagesRead(ctx, chat.ID, alice.ID, []string{"missing-message"}); err != nil {
		t.Fatal(err)
	}

	if view := syncChatByID(t, s, alice.ID, chat.ID); view.UnreadCount != 1 {
		t.Fatalf("an unknown id cleared the badge: unread = %d, want 1", view.UnreadCount)
	}
}

// A message from the user does not count as unread for that user, even when it
// is the newest message of the chat.
func TestUnreadDoesNotCountOwnMessages(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice := createChatListUser(t, s, "alice")
	bob := createChatListUser(t, s, "bob")

	chat, err := s.repos.Chats.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	if _, _, err := s.repos.Messages.AddMessage(ctx, chat.ID, "", alice.ID, alice.Username, "mine", "m1", "", nil, false, ""); err != nil {
		t.Fatal(err)
	}

	if view := syncChatByID(t, s, alice.ID, chat.ID); view.UnreadCount != 0 {
		t.Fatalf("own message counted as unread: %d", view.UnreadCount)
	}
	if view := syncChatByID(t, s, bob.ID, chat.ID); view.UnreadCount != 1 {
		t.Fatalf("unread of the recipient = %d, want 1", view.UnreadCount)
	}
}

func TestSyncMarksReplicaChatHostedRemotely(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice := createChatListUser(t, s, "alice")
	chat := &model.Chat{
		ID: "chat-replica", Type: chatTypeGroup, Name: "remote team",
		Members:      []string{alice.ID, "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}

	view := syncChatByID(t, s, alice.ID, chat.ID)
	if !view.HostedRemotely {
		t.Fatalf("hostedRemotely = false: %+v", view)
	}

	local, err := s.repos.Chats.CreateGroupChat(ctx, "local team", alice.ID, []string{"bob:localhost:8080"}, "")
	if err != nil {
		t.Fatal(err)
	}
	if view := syncChatByID(t, s, alice.ID, local.ID); view.HostedRemotely {
		t.Fatalf("hostedRemotely = true for a local chat: %+v", view)
	}
}

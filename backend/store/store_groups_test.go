package store

import (
	"context"
	"testing"

	"fast_chat/model"
)

func TestCreateThreadAndGet(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")
	s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "Parent", "parent-1", "", nil, false, "")

	thread, err := s.CreateThread(context.Background(), chat.ID, "parent-1", "Parent", "alice")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if thread.ParentMessageID != "parent-1" {
		t.Errorf("expected parent-1, got %s", thread.ParentMessageID)
	}

	got, ok := s.GetThread(context.Background(), thread.ID)
	if !ok {
		t.Fatal("expected to find thread")
	}
	if got.ID != thread.ID {
		t.Errorf("expected %s, got %s", thread.ID, got.ID)
	}

	byParent, ok := s.GetThreadByParentMessage(context.Background(), chat.ID, "parent-1")
	if !ok {
		t.Fatal("expected to find thread by parent message")
	}
	if byParent.ID != thread.ID {
		t.Errorf("expected %s, got %s", thread.ID, byParent.ID)
	}

	_, err = s.CreateThread(context.Background(), chat.ID, "parent-1", "Parent", "alice")
	if err == nil {
		t.Error("expected error for duplicate thread")
	}

	_, err = s.CreateThread(context.Background(), "nonexistent", "msg", "", "")
	if err == nil {
		t.Error("expected error for nonexistent chat")
	}
}

func TestGetThreadsForChat(t *testing.T) {
	s := newTestStore(t)

	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")
	s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "Msg1", "m1", "", nil, false, "")
	s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "Msg2", "m2", "", nil, false, "")

	s.CreateThread(context.Background(), chat.ID, "m1", "Msg1", "alice")
	s.CreateThread(context.Background(), chat.ID, "m2", "Msg2", "alice")

	threads := s.GetThreadsForChat(context.Background(), chat.ID)
	if len(threads) != 2 {
		t.Errorf("expected 2 threads, got %d", len(threads))
	}

	noThreads := s.GetThreadsForChat(context.Background(), "nonexistent")
	if len(noThreads) != 0 {
		t.Errorf("expected 0 threads, got %d", len(noThreads))
	}
}

func TestCreateChatIsPrivate(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")

	chat, err := s.CreateChat(context.Background(), testAlice, testBob, "")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if chat.Type != "private" {
		t.Errorf("expected type=private, got %q", chat.Type)
	}
}

func TestCreateGroupChatBasic(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	createTestUser(t, s, "carol")

	chat, err := s.CreateGroupChat(context.Background(), "Team", testAlice, []string{testBob, testCarol}, "")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if chat.Type != "group" {
		t.Errorf("expected type=group, got %q", chat.Type)
	}
	if chat.Name != "Team" {
		t.Errorf("expected name=Team, got %q", chat.Name)
	}
	if chat.OwnerID != testAlice {
		t.Errorf("expected ownerId=alice:test, got %q", chat.OwnerID)
	}
	if len(chat.Members) != 3 {
		t.Errorf("expected 3 members, got %d", len(chat.Members))
	}
}

func TestCreateGroupChatUnlimitedDuplicates(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	createTestUser(t, s, "carol")

	c1, _ := s.CreateGroupChat(context.Background(), "G1", testAlice, []string{testBob, testCarol}, "")
	c2, _ := s.CreateGroupChat(context.Background(), "G2", testAlice, []string{testBob, testCarol}, "")
	c3, _ := s.CreateGroupChat(context.Background(), "G3", testAlice, []string{testBob, testCarol}, "")

	if c1.ID == c2.ID || c2.ID == c3.ID || c1.ID == c3.ID {
		t.Errorf("expected 3 distinct IDs, got %s %s %s", c1.ID, c2.ID, c3.ID)
	}

	chats := s.GetUserChats(context.Background(), testAlice)
	if len(chats) != 3 {
		t.Errorf("expected 3 chats for alice, got %d", len(chats))
	}
}

func TestCreateGroupChatDeduplicates(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	createTestUser(t, s, "carol")

	chat, err := s.CreateGroupChat(context.Background(), "G", testAlice, []string{testAlice, testBob, testCarol}, "")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if len(chat.Members) != 3 {
		t.Errorf("expected 3 unique members (dedup alice), got %d", len(chat.Members))
	}
}

func TestCreateGroupChatValidation(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")

	// owner + bob = 2 members, valid
	chat, err := s.CreateGroupChat(context.Background(), "G", testAlice, []string{testAlice, testBob}, "")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(chat.Members) != 2 {
		t.Errorf("expected 2 unique members, got %d", len(chat.Members))
	}
}

func TestCreateGroupChatSolo(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")

	chat, err := s.CreateGroupChat(context.Background(), "Solo", testAlice, nil, "")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if chat.Type != "group" {
		t.Errorf("expected type=group, got %q", chat.Type)
	}
	if chat.OwnerID != testAlice {
		t.Errorf("expected ownerId=alice:test, got %q", chat.OwnerID)
	}
	if len(chat.Members) != 1 {
		t.Errorf("expected 1 member (owner only), got %d", len(chat.Members))
	}
}

func TestAddChatMember(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	createTestUser(t, s, "carol")
	createTestUser(t, s, "dave")

	chat, _ := s.CreateGroupChat(context.Background(), "G", testAlice, []string{testBob, testCarol}, "")

	if err := s.AddChatMember(context.Background(), chat.ID, "dave:test", 100); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	got, _ := s.GetChat(context.Background(), chat.ID)
	if len(got.Members) != 4 {
		t.Errorf("expected 4 members, got %d", len(got.Members))
	}

	if err := s.AddChatMember(context.Background(), chat.ID, "dave:test", 100); err != nil {
		t.Errorf("idempotent add should not error: %v", err)
	}

	got, _ = s.GetChat(context.Background(), chat.ID)
	if len(got.Members) != 4 {
		t.Errorf("expected still 4 members after duplicate add, got %d", len(got.Members))
	}

	privateChat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")
	if err := s.AddChatMember(context.Background(), privateChat.ID, testCarol, 100); err == nil {
		t.Error("expected error adding member to private chat")
	}
}

func TestAddChatMemberEnforcesLimit(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")

	chat, _ := s.CreateGroupChat(context.Background(), "G", testAlice, []string{testBob}, "")

	// maxMembers=2: owner + bob already fill the group.
	createTestUser(t, s, "carol")
	if err := s.AddChatMember(context.Background(), chat.ID, testCarol, 2); err == nil {
		t.Error("expected error when adding member beyond the limit")
	}

	got, _ := s.GetChat(context.Background(), chat.ID)
	if len(got.Members) != 2 {
		t.Errorf("expected 2 members after rejected add, got %d", len(got.Members))
	}
}

func TestRemoveChatMember(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	createTestUser(t, s, "carol")

	chat, _ := s.CreateGroupChat(context.Background(), "G", testAlice, []string{testBob, testCarol}, "")

	if err := s.RemoveChatMember(context.Background(), chat.ID, testBob); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	got, _ := s.GetChat(context.Background(), chat.ID)
	if len(got.Members) != 2 {
		t.Errorf("expected 2 members, got %d", len(got.Members))
	}

	if err := s.RemoveChatMember(context.Background(), chat.ID, testCarol); err != nil {
		t.Fatalf("unexpected error removing carol: %v", err)
	}

	got, _ = s.GetChat(context.Background(), chat.ID)
	if len(got.Members) != 1 {
		t.Errorf("expected 1 member remaining, got %d", len(got.Members))
	}

	if err := s.RemoveChatMember(context.Background(), chat.ID, testAlice); err == nil {
		t.Error("expected error: cannot remove the last member")
	}

	if err := s.RemoveChatMember(context.Background(), chat.ID, "nobody:test"); err == nil {
		t.Error("expected error: removing nonexistent user should not error silently")
	}
}

func TestUpdateChatName(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	createTestUser(t, s, "carol")

	chat, _ := s.CreateGroupChat(context.Background(), "Old", testAlice, []string{testBob, testCarol}, "")

	updated, err := s.UpdateChatName(context.Background(), chat.ID, "New")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if updated.Name != "New" {
		t.Errorf("expected New, got %q", updated.Name)
	}

	privateChat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")
	if _, err := s.UpdateChatName(context.Background(), privateChat.ID, "X"); err == nil {
		t.Error("expected error renaming private chat")
	}
}

func TestUpdateChatAvatar(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	createTestUser(t, s, "carol")
	f, _ := s.SaveFile(context.Background(), "hash", "image/png", 100, "a.png", "a.png", "alice:local")

	chat, _ := s.CreateGroupChat(context.Background(), "G", testAlice, []string{testBob, testCarol}, "")

	updated, err := s.UpdateChatAvatar(context.Background(), chat.ID, f.ID)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if updated.AvatarFileID != f.ID {
		t.Errorf("expected avatar %s, got %q", f.ID, updated.AvatarFileID)
	}
}

func TestDeleteChatCascade(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	createTestUser(t, s, "carol")

	chat, _ := s.CreateGroupChat(context.Background(), "G", testAlice, []string{testBob, testCarol}, "")
	msg, _, _ := s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "hi", "", "", nil, false, "")
	thread, _ := s.CreateThread(context.Background(), chat.ID, msg.ID, "hi", "alice")
	s.AddMessage(context.Background(), chat.ID, thread.ID, testBob, "bob", "reply", "", "", nil, false, "")
	f, _ := s.SaveFile(context.Background(), "h", "image/png", 1, "a.png", "a.png", "alice:local")
	s.AddMessageFiles(context.Background(), msg.ID, []string{f.ID})

	if err := s.DeleteChat(context.Background(), chat.ID); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if _, ok := s.GetChat(context.Background(), chat.ID); ok {
		t.Error("expected chat to be deleted")
	}

	if msgs, _, _ := s.GetMessagesPaginated(context.Background(), chat.ID, 100, ""); len(msgs) != 0 {
		t.Errorf("expected 0 messages, got %d", len(msgs))
	}

	if threads := s.GetThreadsForChat(context.Background(), chat.ID); len(threads) != 0 {
		t.Errorf("expected 0 threads, got %d", len(threads))
	}

	var memberCount int64
	s.db.Model(&ChatMember{}).Where("chat_id = ?", chat.ID).Count(&memberCount)
	if memberCount != 0 {
		t.Errorf("expected 0 chat members, got %d", memberCount)
	}

	var fileLinkCount int64
	s.db.Model(&model.MessageFile{}).Where("message_id = ?", msg.ID).Count(&fileLinkCount)
	if fileLinkCount != 0 {
		t.Errorf("expected 0 message_file links, got %d", fileLinkCount)
	}
}

func TestDeleteChatRejectsPrivate(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")

	if err := s.DeleteChat(context.Background(), chat.ID); err == nil {
		t.Error("expected error deleting private chat")
	}
}

func TestGetChatsByAvatarFileID(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	createTestUser(t, s, "carol")
	f, _ := s.SaveFile(context.Background(), "avatar-hash", "image/png", 100, "a.png", "a.png", "alice:local")

	chat, _ := s.CreateGroupChat(context.Background(), "G", testAlice, []string{testBob, testCarol}, "")
	if _, err := s.UpdateChatAvatar(context.Background(), chat.ID, f.ID); err != nil {
		t.Fatalf("set avatar: %v", err)
	}

	ids, err := s.GetChatsByAvatarFileID(context.Background(), f.ID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if len(ids) != 1 || ids[0] != chat.ID {
		t.Errorf("expected [%s], got %v", chat.ID, ids)
	}

	ids, err = s.GetChatsByAvatarFileID(context.Background(), "nonexistent")
	if err != nil {
		t.Fatalf("get nonexistent: %v", err)
	}
	if len(ids) != 0 {
		t.Errorf("expected empty, got %v", ids)
	}
}

func TestAddThreadMessage(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")
	s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "Parent", "parent-1", "", nil, false, "")
	thread, _ := s.CreateThread(context.Background(), chat.ID, "parent-1", "Parent", "alice")

	msg, _, err := s.AddMessage(context.Background(), chat.ID, thread.ID, testBob, "bob", "Reply", "", "", nil, false, "")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if msg.Text != "Reply" {
		t.Errorf("expected 'Reply', got '%s'", msg.Text)
	}

	got, ok := s.GetThread(context.Background(), thread.ID)
	if !ok {
		t.Fatal("expected to find thread")
	}
	if got.MessageCount != 1 {
		t.Errorf("expected MessageCount=1, got %d", got.MessageCount)
	}

	msgs, _, _ := s.GetThreadMessagesPaginated(context.Background(), thread.ID, 10, "")
	if len(msgs) != 1 {
		t.Errorf("expected 1 thread message, got %d", len(msgs))
	}

	_, _, err = s.AddMessage(context.Background(), "", "nonexistent", testAlice, "alice", "test", "", "", nil, false, "")
	if err == nil {
		t.Error("expected error for nonexistent thread")
	}
}

func TestAddConnectionForSession(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")

	if s.IsOnline(testAlice) {
		t.Error("expected user to be offline right after creation")
	}

	s.AddConnectionForSession(testAlice, "")

	if !s.IsOnline(testAlice) {
		t.Error("expected user to be online after AddConnection")
	}

	s.RemoveConnectionForSession(testAlice, "")

	if s.IsOnline(testAlice) {
		t.Error("expected user to be offline after RemoveConnection")
	}
}

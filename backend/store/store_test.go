package store

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"

	"fast_chat/model"
)

const (
	testAlice  = "alice:test"
	testBob    = "bob:test"
	testCarol  = "carol:test"
	testEdited = "Edited!"
)

func newTestStore(t *testing.T) *Store {
	t.Helper()

	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}

	if err := db.AutoMigrate(&model.User{}, &model.Session{}, &model.Chat{}, &ChatMember{}, &model.Message{}, &model.GroupCall{}, &model.GroupCallKey{}, &model.MessageReaction{}, &model.ReactionDeletion{}, &model.ChatPin{}, &model.PinnedChat{}, &model.UserBlock{}, &model.UserDevice{}, &model.Thread{}, &model.File{}, &model.MessageFile{}, &model.DeletedMessage{}, &model.DeletedChat{}, &model.MessageReadStatus{}, &model.PushSubscription{}, &model.FederationOp{}, &model.FederationCursor{}, &model.Bot{}, &model.BotChat{}, &model.BotUpdate{}, &model.BotCallbackQuery{}, &model.BotFatherState{}, &model.AdminAuditLog{}); err != nil {
		t.Fatal(err)
	}
	if err := createGroupCallIndexes(db); err != nil {
		t.Fatal(err)
	}

	return New(db)
}

func createTestUser(t *testing.T, s *Store, nick string) *model.User {
	t.Helper()
	user, err := s.CreateUser(context.Background(), nick+"@test.local", nick, "test", 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return user
}

func TestCreateUser(t *testing.T) {
	s := newTestStore(t)

	user, err := s.CreateUser(context.Background(), "alice@test.local", "alice", "localhost:8080", 24*time.Hour)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if user.ID != "alice:localhost:8080" {
		t.Errorf("expected ID alice:localhost:8080, got %s", user.ID)
	}
	if user.Username != "alice" {
		t.Errorf("expected Nick alice, got %s", user.Username)
	}
	if user.Token == "" {
		t.Error("expected non-empty token")
	}

	_, err = s.CreateUser(context.Background(), "alice@test.local", "alice", "localhost:8080", 24*time.Hour)
	if err == nil {
		t.Error("expected error for duplicate nick")
	}
}

func TestGetUserByToken(t *testing.T) {
	s := newTestStore(t)

	user := createTestUser(t, s, "bob")
	found, ok := s.GetUserByToken(context.Background(), user.Token)
	if !ok {
		t.Fatal("expected to find user by token")
	}
	if found.ID != user.ID {
		t.Errorf("expected %s, got %s", user.ID, found.ID)
	}

	_, ok = s.GetUserByToken(context.Background(), "invalid-token")
	if ok {
		t.Error("expected false for invalid token")
	}
}

func TestGetUserByID(t *testing.T) {
	s := newTestStore(t)

	user := createTestUser(t, s, "carol")
	found, ok := s.GetUserByID(context.Background(), user.ID)
	if !ok {
		t.Fatal("expected to find user by ID")
	}
	if found.Username != "carol" {
		t.Errorf("expected carol, got %s", found.Username)
	}
}

func TestSearchUsers(t *testing.T) {
	s := newTestStore(t)

	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	createTestUser(t, s, "dalia")

	results := s.SearchUsers(context.Background(), "ali", "")
	if len(results) != 2 {
		t.Errorf("expected 2 results (alice, dalia), got %d", len(results))
	}

	results = s.SearchUsers(context.Background(), "bob", "")
	if len(results) != 1 {
		t.Errorf("expected 1 result, got %d", len(results))
	}

	results = s.SearchUsers(context.Background(), "xyz", "")
	if len(results) != 0 {
		t.Errorf("expected 0 results, got %d", len(results))
	}

	results = s.SearchUsers(context.Background(), "ali", testAlice)
	if len(results) != 1 {
		t.Errorf("expected 1 result (dalia excluding alice), got %d", len(results))
	}
}

func TestCreateChat(t *testing.T) {
	s := newTestStore(t)

	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")

	chat, err := s.CreateChat(context.Background(), testAlice, testBob, "")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if len(chat.Members) != 2 {
		t.Errorf("expected 2 members, got %d", len(chat.Members))
	}

	same, err := s.CreateChat(context.Background(), testAlice, testBob, "")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if same.ID != chat.ID {
		t.Error("expected same chat ID for existing conversation")
	}
}

func TestGetUserChats(t *testing.T) {
	s := newTestStore(t)

	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	createTestUser(t, s, "carol")

	s.CreateChat(context.Background(), testAlice, testBob, "")
	s.CreateChat(context.Background(), testAlice, testCarol, "")

	chats := s.GetUserChats(context.Background(), testAlice)
	if len(chats) != 2 {
		t.Errorf("expected 2 chats, got %d", len(chats))
	}

	chats = s.GetUserChats(context.Background(), testBob)
	if len(chats) != 1 {
		t.Errorf("expected 1 chat, got %d", len(chats))
	}
}

func TestAddMessage(t *testing.T) {
	s := newTestStore(t)

	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")

	msg, _, err := s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "Hello!", "", "", nil, false, "")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if msg.Text != "Hello!" {
		t.Errorf("expected 'Hello!', got '%s'", msg.Text)
	}
	if msg.FromID != testAlice {
		t.Errorf("expected alice:test, got %s", msg.FromID)
	}
	if msg.ChatID != chat.ID {
		t.Errorf("expected %s, got %s", chat.ID, msg.ChatID)
	}

	_, _, err = s.AddMessage(context.Background(), "nonexistent", "", testAlice, "alice", "test", "", "", nil, false, "")
	if err == nil {
		t.Error("expected error for nonexistent chat")
	}
}

func TestEditMessage(t *testing.T) {
	s := newTestStore(t)

	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")
	msg, _, _ := s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "Hello", "", "", nil, false, "")

	updated, err := s.EditMessage(context.Background(), chat.ID, "", msg.ID, testAlice, testEdited, nil, false, nil, nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if updated.Text != testEdited {
		t.Errorf("expected 'Edited!', got '%s'", updated.Text)
	}
	if updated.EditedAt == nil {
		t.Error("expected EditedAt to be set")
	}

	_, err = s.EditMessage(context.Background(), chat.ID, "", msg.ID, testBob, "Hacked!", nil, false, nil, nil)
	if err == nil {
		t.Error("expected error when bob edits alice's message")
	}
}

func TestDeleteMessage(t *testing.T) {
	s := newTestStore(t)

	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")
	msg, _, _ := s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "Hello", "", "", nil, false, "")

	err := s.DeleteMessage(context.Background(), chat.ID, msg.ID, testAlice)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	err = s.DeleteMessage(context.Background(), chat.ID, "nonexistent", testAlice)
	if err == nil {
		t.Error("expected error for nonexistent message")
	}
}

func TestAddMessageFilesDedupesIDs(t *testing.T) {
	s := newTestStore(t)

	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")
	msg, _, _ := s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "Hello", "", "", nil, false, "")

	f1, _ := s.SaveFile(context.Background(), "duphash1", "image/png", 100, "a.png", "a.png", "alice:local")

	// ["a","a"] with a live "a" attaches once instead of failing the
	// existence check or the primary key (idempotent retry with dupes).
	if err := s.AddMessageFiles(context.Background(), msg.ID, []string{f1.ID, f1.ID}); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	files, err := s.GetMessageFiles(context.Background(), msg.ID)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(files) != 1 || files[0].ID != f1.ID {
		t.Fatalf("expected exactly [f1], got %v", files)
	}
}

func TestSetMessageFiles(t *testing.T) {
	s := newTestStore(t)

	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")
	msg, _, _ := s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "Hello", "", "", nil, false, "")

	f1, _ := s.SaveFile(context.Background(), "hash1", "image/png", 100, "a.png", "a.png", "alice:local")
	f2, _ := s.SaveFile(context.Background(), "hash2", "application/pdf", 200, "b.pdf", "b.pdf", "alice:local")
	f3, _ := s.SaveFile(context.Background(), "hash3", "text/plain", 50, "c.txt", "c.txt", "alice:local")

	if err := s.AddMessageFiles(context.Background(), msg.ID, []string{f1.ID, f2.ID}); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if err := s.SetMessageFiles(context.Background(), msg.ID, []string{f2.ID, f3.ID}); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	files, err := s.GetMessageFiles(context.Background(), msg.ID)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if len(files) != 2 {
		t.Fatalf("expected 2 files, got %d", len(files))
	}

	ids := map[string]bool{files[0].ID: true, files[1].ID: true}
	if !ids[f2.ID] || !ids[f3.ID] {
		t.Errorf("expected f2 and f3, got %v", ids)
	}
	if ids[f1.ID] {
		t.Error("f1 should have been removed")
	}
}

func TestEditThreadMessage(t *testing.T) {
	s := newTestStore(t)

	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")
	parent, _, _ := s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "parent", "", "", nil, false, "")
	thread, _ := s.CreateThread(context.Background(), chat.ID, parent.ID, parent.Text, parent.FromNick)
	msg, _, _ := s.AddMessage(context.Background(), chat.ID, thread.ID, testAlice, "alice", "Hello", "", "", nil, false, "")

	updated, err := s.EditMessage(context.Background(), chat.ID, thread.ID, msg.ID, testAlice, testEdited, nil, false, nil, nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if updated.Text != testEdited {
		t.Errorf("expected 'Edited!', got '%s'", updated.Text)
	}
	if updated.EditedAt == nil {
		t.Error("expected EditedAt to be set")
	}

	_, err = s.EditMessage(context.Background(), chat.ID, thread.ID, msg.ID, testBob, "Hacked!", nil, false, nil, nil)
	if err == nil {
		t.Error("expected error when bob edits alice's thread message")
	}

	_, err = s.EditMessage(context.Background(), "", "nonexistent", msg.ID, testAlice, "x", nil, false, nil, nil)
	if err == nil {
		t.Error("expected error for nonexistent thread")
	}
}

func TestMessageLocation(t *testing.T) {
	s := newTestStore(t)

	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")

	loc := &model.Location{Lat: 51.505, Lng: -0.09}
	msg, _, err := s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "Meet here", "", "", loc, false, "")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if msg.Location == nil {
		t.Fatal("expected location to be set on the new message")
	}
	if msg.Location.Lat != 51.505 || msg.Location.Lng != -0.09 {
		t.Errorf("unexpected coords: %+v", msg.Location)
	}

	// Reading from DB should preserve the location.
	loaded, err := s.GetMessage(context.Background(), chat.ID, msg.ID)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if loaded.Location == nil {
		t.Fatal("expected location to round-trip through the DB")
	}
	if loaded.Location.Lat != 51.505 || loaded.Location.Lng != -0.09 {
		t.Errorf("unexpected round-tripped coords: %+v", loaded.Location)
	}
}

func TestEditMessageLocation(t *testing.T) {
	s := newTestStore(t)

	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")
	msg, _, _ := s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "x", "", "", nil, false, "")

	// Set initial location.
	updated, err := s.EditMessage(context.Background(), chat.ID, "", msg.ID, testAlice, "x", &model.Location{Lat: 1, Lng: 2}, false, nil, nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if updated.Location == nil || updated.Location.Lat != 1 || updated.Location.Lng != 2 {
		t.Errorf("expected location to be set, got %+v", updated.Location)
	}

	// Replace with a different location.
	updated, err = s.EditMessage(context.Background(), chat.ID, "", msg.ID, testAlice, "x", &model.Location{Lat: 3, Lng: 4}, false, nil, nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if updated.Location == nil || updated.Location.Lat != 3 || updated.Location.Lng != 4 {
		t.Errorf("expected replaced location, got %+v", updated.Location)
	}

	// Clear the location.
	updated, err = s.EditMessage(context.Background(), chat.ID, "", msg.ID, testAlice, "x", nil, true, nil, nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if updated.Location != nil {
		t.Errorf("expected location to be cleared, got %+v", updated.Location)
	}

	// Leave unchanged (no location params).
	updated, err = s.EditMessage(context.Background(), chat.ID, "", msg.ID, testAlice, "new text", nil, false, nil, nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if updated.Location != nil {
		t.Errorf("expected location to remain nil, got %+v", updated.Location)
	}
}

func TestReplyToLocation(t *testing.T) {
	s := newTestStore(t)

	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")
	parent, _, _ := s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "x", "", "", &model.Location{Lat: 10, Lng: 20}, false, "")

	reply, _, err := s.AddMessage(context.Background(), chat.ID, "", testBob, "bob", "reply", "", parent.ID, nil, false, "")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if reply.ReplyTo == nil {
		t.Fatal("expected reply-to info to be set")
	}
	if reply.ReplyTo.Location == nil || reply.ReplyTo.Location.Lat != 10 || reply.ReplyTo.Location.Lng != 20 {
		t.Errorf("expected reply-to to carry parent location, got %+v", reply.ReplyTo.Location)
	}
}

func TestGetMessagesPaginated(t *testing.T) {
	s := newTestStore(t)

	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")

	for i := range 10 {
		s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", fmt.Sprintf("msg-%d", i), "", "", nil, false, "")
	}

	msgs, next, hasMore := s.GetMessagesPaginated(context.Background(), chat.ID, 4, "")
	if len(msgs) != 4 {
		t.Errorf("expected 4 messages, got %d", len(msgs))
	}
	if next == "" {
		t.Error("expected nextCursor for first page")
	}
	if !hasMore {
		t.Error("expected hasMore=true for first page")
	}

	msgs, _, hasMore = s.GetMessagesPaginated(context.Background(), chat.ID, 10, next)
	if len(msgs) != 6 {
		t.Errorf("expected 6 messages (remaining), got %d", len(msgs))
	}
	if hasMore {
		t.Error("expected hasMore=false after loading all")
	}

	msgs, _, _ = s.GetMessagesPaginated(context.Background(), chat.ID, 100, "")
	if len(msgs) != 10 {
		t.Errorf("expected all 10 messages, got %d", len(msgs))
	}
}

func TestCreateRemoteChat(t *testing.T) {
	s := newTestStore(t)

	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")

	chat := &model.Chat{
		ID:           "remote-chat-id",
		Members:      []string{"alice:local", "bob:remote"},
		CreatedAt:    time.Now(),
		RemoteServer: "remote.com",
	}

	s.CreateRemoteChat(context.Background(), chat)

	got, ok := s.GetChat(context.Background(), "remote-chat-id")
	if !ok {
		t.Fatal("expected to find remote chat")
	}
	if got.RemoteServer != "remote.com" {
		t.Errorf("expected RemoteServer=remote.com, got %s", got.RemoteServer)
	}
}

func TestAddRawMessage(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")

	msg := &model.Message{
		ID:     "raw-1",
		ChatID: chat.ID,
		FromID: testBob,
		Text:   "from remote",
	}

	err := s.AddRawMessage(context.Background(), msg)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	msgs, _, _ := s.GetMessagesPaginated(context.Background(), chat.ID, 100, "")
	if len(msgs) != 1 {
		t.Fatalf("expected 1 message, got %d", len(msgs))
	}
	if msgs[0].ID != "raw-1" {
		t.Errorf("expected raw-1, got %s", msgs[0].ID)
	}

	err = s.AddRawMessage(context.Background(), &model.Message{ChatID: "nonexistent"})
	if err == nil {
		t.Error("expected error for nonexistent chat")
	}
}

func TestEditRawMessage(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")
	s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "Hello", "msg-1", "", nil, false, "")

	now := time.Now()
	err := s.EditRawMessage(context.Background(), chat.ID, "msg-1", testEdited, now, nil, false, nil, nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	msg, err := s.GetMessage(context.Background(), chat.ID, "msg-1")
	if err != nil {
		t.Fatal(err)
	}
	if msg.Text != testEdited {
		t.Errorf("expected 'Edited!', got '%s'", msg.Text)
	}
	if msg.EditedAt == nil {
		t.Error("expected EditedAt to be set")
	}

	err = s.EditRawMessage(context.Background(), chat.ID, "nonexistent", "", time.Now(), nil, false, nil, nil)
	if err == nil {
		t.Error("expected error for nonexistent message")
	}
}

func TestDeleteRawMessage(t *testing.T) {
	s := newTestStore(t)
	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	chat, _ := s.CreateChat(context.Background(), testAlice, testBob, "")
	s.AddMessage(context.Background(), chat.ID, "", testAlice, "alice", "Hello", "msg-1", "", nil, false, "")

	err := s.DeleteRawMessage(context.Background(), chat.ID, "msg-1")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	msgs, _, _ := s.GetMessagesPaginated(context.Background(), chat.ID, 100, "")
	if len(msgs) != 0 {
		t.Errorf("expected 0 messages, got %d", len(msgs))
	}

	err = s.DeleteRawMessage(context.Background(), chat.ID, "nonexistent")
	if err == nil {
		t.Error("expected error for nonexistent message")
	}
}

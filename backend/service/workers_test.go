package service

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"fast_chat/model"
	"fast_chat/store"
)

// One pass of the session cleanup removes both kinds of expired state and
// leaves fresh rows alone: the worker body has to stay drivable without a
// ticker, or the retention window is only ever tested through it.
func TestCleanupExpiredStateStep(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	oldSession, _, err := s.repos.Auth.CreateSession(ctx, alice.ID, "old-device", "Old", "test", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	freshSession, _, err := s.repos.Auth.CreateSession(ctx, alice.ID, "fresh-device", "Fresh", "test", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	old := time.Now().UTC().Add(-stateRetention - time.Hour).Truncate(time.Second)
	if err := s.testDB().Model(&model.Session{}).
		Where("id = ?", oldSession.ID).Update("expires_at", old).Error; err != nil {
		t.Fatal(err)
	}

	chat, err := s.repos.Chats.CreateChat(ctx, alice.ID, "bob:remote.test", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.repos.Messages.AddMessage(ctx, chat.ID, "", alice.ID, "alice", "hi", "m1", "", nil, false, ""); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Reactions.AddMessageReactionAt(ctx, "m1", alice.ID, "👍", old); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Reactions.RemoveMessageReactionAt(ctx, "m1", alice.ID, "👍", old); err != nil {
		t.Fatal(err)
	}

	// A call that ended outside the key retention loses its envelopes; the
	// worker has to wire that pass in, not only the session sweep.
	group, err := s.repos.Chats.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	call, _, err := s.repos.GroupCalls.CreateGroupCall(ctx, group.ID, alice.ID, "call-old", "card-old")
	if err != nil {
		t.Fatal(err)
	}
	key := &model.GroupCallKey{
		CallID: call.ID, Version: 1, Envelopes: "[]", CreatedBy: alice.ID, CreatedAt: time.Now().UTC(),
	}
	if err := s.repos.GroupCalls.PutGroupCallKey(ctx, key); err != nil {
		t.Fatal(err)
	}
	if err := s.testDB().Model(&model.GroupCall{}).Where("id = ?", call.ID).
		Update("started_at", old.Add(-time.Hour)).Error; err != nil {
		t.Fatal(err)
	}
	if _, ok := s.repos.GroupCalls.EndGroupCall(ctx, call.ID, "test", old); !ok {
		t.Fatal("the call was not ended")
	}

	s.cleanupExpiredState(ctx)

	if _, ok := s.repos.GroupCalls.LatestGroupCallKey(ctx, call.ID); ok {
		t.Error("the key of a call ended outside the retention survived")
	}

	if _, ok := s.repos.Auth.GetSessionByID(ctx, oldSession.ID); ok {
		t.Error("an expired session survived the cleanup pass")
	}
	if _, ok := s.repos.Auth.GetSessionByID(ctx, freshSession.ID); !ok {
		t.Error("the cleanup pass removed a live session")
	}

	var tombstones int64
	if err := s.testDB().Model(&model.ReactionDeletion{}).Count(&tombstones).Error; err != nil {
		t.Fatal(err)
	}
	if tombstones != 0 {
		t.Errorf("reaction tombstones left: %d", tombstones)
	}
}

// One pass of the file GC removes an old unattached upload together with its
// blob on disk.
func TestSweepOrphanFilesStep(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	file, err := s.repos.Files.SaveFile(ctx, "orphan-hash", "text/plain", 7, "notes.txt", "orphan/notes.txt", alice.ID)
	if err != nil {
		t.Fatal(err)
	}
	storeBlob(t, s, file.StoragePath)

	old := time.Now().UTC().Add(-orphanFileRetention - time.Hour)
	if err := s.testDB().Model(&model.File{}).
		Where("id = ?", file.ID).Update("created_at", old).Error; err != nil {
		t.Fatal(err)
	}

	s.sweepOrphanFiles(ctx)

	if _, err := s.repos.Files.GetFile(ctx, file.ID); !errors.Is(err, store.ErrFileNotFound) {
		t.Fatalf("orphan file row survived: %v", err)
	}
	if _, err := os.Stat(filepath.Join(s.cfg.Uploads.Dir, file.StoragePath)); !os.IsNotExist(err) {
		t.Fatalf("orphan blob survived: %v", err)
	}
}

// One pass of the reconcile worker ends a call whose chat is gone: a lost
// webhook must not leave "call in progress" forever.
func TestReconcileGroupCallsStep(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	group, err := s.repos.Chats.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}

	call, _, err := s.repos.GroupCalls.CreateGroupCall(ctx, group.ID, alice.ID, "call-orphan", "card-orphan")
	if err != nil {
		t.Fatal(err)
	}

	// The chat row disappears (deleted by another path mid-call).
	if err := s.testDB().Exec("DELETE FROM chats WHERE id = ?", group.ID).Error; err != nil {
		t.Fatal(err)
	}

	s.reconcileGroupCalls(ctx)

	stored, ok := s.repos.GroupCalls.GetGroupCall(ctx, call.ID)
	if !ok {
		t.Fatal("the call row is gone")
	}
	if stored.Status != model.GroupCallStatusEnded || stored.EndReason != "chat_deleted" {
		t.Fatalf("call = %+v, want it ended as chat_deleted", stored)
	}
}

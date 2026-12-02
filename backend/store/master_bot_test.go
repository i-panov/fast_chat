package store

import (
	"context"
	"testing"

	"fast_chat/model"
)

// Renaming the built-in bot must move its chat pins too: a pin left on the old
// user id is invisible in the list and counts against the limit forever.
func TestMigrateLegacyMasterBotRewritesPinnedChats(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	legacy := createTestUser(t, s, "fastchat_bot")
	alice := createTestUser(t, s, "alice")

	newID := "root_bot:test"

	chat, err := s.CreateChat(ctx, legacy.ID, alice.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	if err := s.PinChat(ctx, legacy.ID, chat.ID); err != nil {
		t.Fatal(err)
	}

	if err := s.MigrateLegacyMasterBot(ctx, legacy.ID, newID, "root_bot", "Root Bot"); err != nil {
		t.Fatalf("migration: %v", err)
	}

	var orphan int64
	if err := s.DB().Model(&model.PinnedChat{}).Where("user_id = ?", legacy.ID).Count(&orphan).Error; err != nil {
		t.Fatal(err)
	}
	if orphan != 0 {
		t.Fatalf("pins left on the legacy id: %d", orphan)
	}

	var moved int64
	if err := s.DB().Model(&model.PinnedChat{}).Where("user_id = ? AND chat_id = ?", newID, chat.ID).Count(&moved).Error; err != nil {
		t.Fatal(err)
	}
	if moved != 1 {
		t.Fatalf("pins moved to the new id = %d, want 1", moved)
	}
}

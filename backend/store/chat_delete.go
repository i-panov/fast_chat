package store

import (
	"context"
	"slices"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"fast_chat/model"
)

func (s *Store) DeleteChat(ctx context.Context, chatID string) error {
	chat, err := s.GetChatE(ctx, chatID)
	if err != nil {
		return err
	}
	if chat == nil {
		return ErrChatNotFound
	}

	if chat.Type != chatTypeGroup && chat.Type != chatTypeChannel {
		return ErrDeleteNonGroup
	}

	return s.deleteChatTx(ctx, chat, nil)
}

// HideChatForUser removes a private chat from one member's list. The chat
// itself stays for the other side; the tombstone is the same record the sync
// delta uses to tell clients that the chat is gone. Groups are deleted for
// everyone and favorites are not deletable.
func (s *Store) HideChatForUser(ctx context.Context, chatID, userID string) error {
	chat, err := s.GetChatE(ctx, chatID)
	if err != nil {
		return err
	}
	if chat == nil {
		return ErrChatNotFound
	}

	if chat.Type == chatTypeGroup {
		return ErrDeleteGroupForUser
	}

	if chat.Type == chatTypeSelf {
		return ErrDeleteSelfChat
	}

	if !slices.Contains(chat.Members, userID) {
		return ErrChatNotFound
	}

	tomb := model.DeletedChat{
		ChatID:    chatID,
		UserID:    userID,
		DeletedAt: time.Now().UTC(),
	}

	// The tombstone and the pin removal share one transaction: a failure of
	// the second statement would otherwise leave the chat hidden while its
	// pin keeps occupying one of the five slots.
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.OnConflict{UpdateAll: true}).
			Create(&tomb).Error; err != nil {
			return err
		}

		if tx.Migrator().HasTable(&model.PinnedChat{}) {
			if err := tx.Where("user_id = ? AND chat_id = ?", userID, chatID).
				Delete(&model.PinnedChat{}).Error; err != nil {
				return err
			}
		}

		return nil
	})
}

// ClearChatDeletesForChat clears tombstones only for users who are members
// now. The caller's chat snapshot may predate a concurrent removal; using it
// would erase the tombstone of a user who was just removed and make the chat
// reappear for them forever.
func (s *Store) ClearChatDeletesForChat(ctx context.Context, chatID string) error {
	return s.db.WithContext(ctx).
		Where("chat_id = ? AND user_id IN (SELECT user_id FROM chat_members WHERE chat_id = ?)", chatID, chatID).
		Delete(&model.DeletedChat{}).Error
}

// ClearChatDeletes removes the tombstones after a chat is reopened: a member
// who deleted the chat gets it back when the other side starts it again.
func (s *Store) ClearChatDeletes(ctx context.Context, chatID string, userIDs ...string) error {
	if len(userIDs) == 0 {
		return nil
	}

	return s.db.WithContext(ctx).
		Where("chat_id = ? AND user_id IN ?", chatID, userIDs).
		Delete(&model.DeletedChat{}).Error
}

// DeleteChatAsAdmin removes a chat of any type. Moderation must be able to
// take down a private or self chat too; the store-level DeleteChat stays
// group-only for the owner-facing endpoint.
func (s *Store) DeleteChatAsAdmin(ctx context.Context, chatID string, audit *model.AdminAuditLog) error {
	chat, err := s.GetChatE(ctx, chatID)
	if err != nil {
		return err
	}
	if chat == nil {
		return ErrChatNotFound
	}

	return s.deleteChatTx(ctx, chat, audit)
}

// endChatGroupCallsTx closes the active call of a deleted chat and drops its
// envelopes. Ended call rows stay so a card in the history still renders; the
// reconcile job also ends calls, but this closes the window until its tick.
func endChatGroupCallsTx(tx *gorm.DB, chatID string, now time.Time) error {
	if !tx.Migrator().HasTable(&model.GroupCall{}) {
		return nil
	}

	if err := tx.Model(&model.GroupCall{}).
		Where("chat_id = ? AND status = ?", chatID, model.GroupCallStatusActive).
		Updates(map[string]any{
			colStatus:      model.GroupCallStatusEnded,
			fieldEndedAt:   now,
			fieldEndReason: "chat_deleted",
		}).Error; err != nil {
		return err
	}

	if tx.Migrator().HasTable(&model.GroupCallKey{}) {
		if err := tx.Where("call_id IN (SELECT id FROM group_calls WHERE chat_id = ?)", chatID).
			Delete(&model.GroupCallKey{}).Error; err != nil {
			return err
		}
	}

	if !tx.Migrator().HasTable(&model.ChannelKey{}) {
		return nil
	}

	return tx.Where("chat_id = ?", chatID).Delete(&model.ChannelKey{}).Error
}

// deleteChatTx hides the chat in a short first transaction and then removes
// its rows in bounded batches, each in its own transaction. Deleting a channel
// with hundreds of thousands of messages in one write transaction held the
// SQLite write lock for seconds/minutes and made every other writer fail with
// SQLITE_BUSY. Phase one writes the per-member tombstones and removes the chat
// row so no new request can observe it; phase two drains messages in batches
// with a fresh lock per batch.
func (s *Store) deleteChatTx(ctx context.Context, chat *model.Chat, audit *model.AdminAuditLog) error {
	now := time.Now().UTC()
	if err := s.beginDeleteChat(ctx, chat, now); err != nil {
		return err
	}
	if err := s.deleteChatMessageBatches(ctx, chat.ID, now); err != nil {
		return err
	}
	return s.finishDeleteChat(ctx, chat.ID, now, audit)
}

func (s *Store) beginDeleteChat(ctx context.Context, chat *model.Chat, now time.Time) error {
	chatID := chat.ID
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// Re-read the members inside the transaction: the caller's snapshot
		// may predate a join, and a member who is not tombstoned would keep
		// the chat forever while the rows behind it are gone.
		var members []string
		if err := tx.Model(&ChatMember{}).Where("chat_id = ?", chatID).Pluck("user_id", &members).Error; err != nil {
			return err
		}
		if len(members) == 0 {
			members = chat.Members
		}
		if err := writeChatDeleteTombs(tx, chatID, members, now); err != nil {
			return err
		}
		return tx.Where("id = ?", chatID).Delete(&model.Chat{}).Error
	})
}

func (s *Store) deleteChatMessageBatches(ctx context.Context, chatID string, now time.Time) error {
	for {
		deleted, err := s.deleteChatMessageBatch(ctx, chatID, now)
		if err != nil {
			return err
		}
		if deleted < deleteBatchRows {
			return nil
		}
	}
}

func (s *Store) finishDeleteChat(
	ctx context.Context,
	chatID string,
	now time.Time,
	audit *model.AdminAuditLog,
) error {

	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// Pins have no cascade of their own: an orphan row would make the
		// recreated chat (the favorites one has a deterministic id) serve
		// pinnedMessageIds pointing at messages that no longer exist.
		if err := tx.Where("chat_id = ?", chatID).Delete(&model.ChatPin{}).Error; err != nil {
			return err
		}
		if tx.Migrator().HasTable(&model.PinnedChat{}) {
			if err := tx.Where("chat_id = ?", chatID).Delete(&model.PinnedChat{}).Error; err != nil {
				return err
			}
		}
		// Clean any reaction rows left for messages that raced with the
		// message batches (the subquery is empty once all messages are gone).
		if err := tx.Where("message_id IN (SELECT id FROM messages WHERE chat_id = ?)", chatID).
			Delete(&model.MessageReaction{}).Error; err != nil {
			return err
		}
		if tx.Migrator().HasTable(&model.ReactionDeletion{}) {
			if err := tx.Where("message_id IN (SELECT id FROM messages WHERE chat_id = ?)", chatID).
				Delete(&model.ReactionDeletion{}).Error; err != nil {
				return err
			}
		}
		if err := tx.Where("chat_id = ?", chatID).Delete(&model.Thread{}).Error; err != nil {
			return err
		}
		if err := endChatGroupCallsTx(tx, chatID, now); err != nil {
			return err
		}
		if err := tx.Where("chat_id = ?", chatID).Delete(&ChatMember{}).Error; err != nil {
			return err
		}
		// A deleted bot chat must not leave bot_chats pointing at a missing
		// row: OpenBotChat would create a new chat but bot_chats would keep
		// the old id, and the bot could never answer again.
		if tx.Migrator().HasTable(&model.BotChat{}) {
			if err := tx.Where("chat_id = ?", chatID).Delete(&model.BotChat{}).Error; err != nil {
				return err
			}
		}
		if tx.Migrator().HasTable(&model.BotCallbackQuery{}) {
			if err := tx.Where("chat_id = ?", chatID).Delete(&model.BotCallbackQuery{}).Error; err != nil {
				return err
			}
		}
		return insertAuditTx(tx, audit)
	})
}

// deleteChatMessageBatch removes up to deleteBatchRows messages of a chat in
// one short transaction and returns how many rows it deleted. DeletedMessage
// tombstones are written first so clients learn about every removed id even
// if the next batch fails.
func (s *Store) deleteChatMessageBatch(ctx context.Context, chatID string, at time.Time) (int, error) {
	deleted := 0
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var msgIDs []string
		if err := tx.Model(&model.Message{}).
			Where("chat_id = ?", chatID).
			Order("id ASC").
			Limit(deleteBatchRows).
			Pluck("id", &msgIDs).Error; err != nil {
			return err
		}
		if len(msgIDs) == 0 {
			return nil
		}

		tombs := make([]model.DeletedMessage, 0, len(msgIDs))
		for _, mid := range msgIDs {
			tombs = append(tombs, model.DeletedMessage{
				ChatID:    chatID,
				MessageID: mid,
				DeletedAt: at,
			})
		}
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&tombs).Error; err != nil {
			return err
		}

		if err := tx.Where("message_id IN ?", msgIDs).Delete(&model.MessageFile{}).Error; err != nil {
			return err
		}
		if err := tx.Where("message_id IN ?", msgIDs).Delete(&model.MessageReaction{}).Error; err != nil {
			return err
		}
		if tx.Migrator().HasTable(&model.ReactionDeletion{}) {
			if err := tx.Where("message_id IN ?", msgIDs).Delete(&model.ReactionDeletion{}).Error; err != nil {
				return err
			}
		}
		// Read receipts of deleted messages must go with them: otherwise
		// they linger forever and are still served for removed messages.
		// The table may not exist in older test schemas, so probe first.
		if tx.Migrator().HasTable(&model.MessageReadStatus{}) {
			if err := tx.Where("message_id IN ?", msgIDs).Delete(&model.MessageReadStatus{}).Error; err != nil {
				return err
			}
		}

		result := tx.Where("chat_id = ? AND id IN ?", chatID, msgIDs).Delete(&model.Message{})
		if result.Error != nil {
			return result.Error
		}
		deleted = int(result.RowsAffected)
		return nil
	})
	return deleted, err
}

// writeChatDeleteTombs records that the given members no longer have the
// chat. A member can leave and come back, so an existing tombstone is
// refreshed instead of being kept: the timestamp has to describe the latest
// removal, otherwise a client whose cursor is past the first removal would
// never learn about the second one.
func writeChatDeleteTombs(tx *gorm.DB, chatID string, members []string, at time.Time) error {
	if len(members) == 0 {
		return nil
	}

	tombs := make([]model.DeletedChat, 0, len(members))
	for _, memberID := range members {
		tombs = append(tombs, model.DeletedChat{
			ChatID:    chatID,
			UserID:    memberID,
			DeletedAt: at,
		})
	}

	return tx.Clauses(clause.OnConflict{UpdateAll: true}).Create(&tombs).Error
}

// PruneDeletedMessages removes tombstones older than cutoff. A client offline
// longer than the retention window re-reads the history instead.
func (s *Store) PruneDeletedMessages(ctx context.Context, cutoff time.Time) (int64, error) {
	result := s.db.WithContext(ctx).
		Where("deleted_at < ?", cutoff.UTC()).
		Delete(&model.DeletedMessage{})
	if result.Error != nil {
		return 0, result.Error
	}

	return result.RowsAffected, nil
}

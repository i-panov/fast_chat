package store

import (
	"context"
	"errors"
	"slices"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"fast_chat/model"
)

func (s *Store) AddChatMember(ctx context.Context, chatID, userID string, maxMembers int) error {
	chat, err := s.GetChatE(ctx, chatID)
	if err != nil {
		return err
	}
	if chat == nil {
		return ErrChatNotFound
	}

	if chat.Type != chatTypeGroup && chat.Type != chatTypeChannel {
		return ErrAddMemberToPrivate
	}

	if slices.Contains(chat.Members, userID) {
		return nil
	}

	// The count check and insert run in a single write transaction so
	// concurrent AddChatMember calls cannot exceed maxMembers. SQLite
	// serializes write transactions, making this atomic. The insert is an
	// upsert so two concurrent adds of the same user do not race into a
	// UNIQUE failure after both passing the fast-path Contains above.
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var count int64
		if err := tx.Model(&ChatMember{}).Where("chat_id = ?", chatID).Count(&count).Error; err != nil {
			return err
		}

		if maxMembers > 0 && count >= int64(maxMembers) {
			return ErrTooManyMembers
		}

		role := RoleMember
		if chat.Type == chatTypeChannel {
			role = RoleSubscriber
		}

		readAt := time.Now().UTC()
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).
			Create(&ChatMember{ChatID: chatID, UserID: userID, Role: role, LastReadAt: &readAt}).Error; err != nil {
			return err
		}

		// A member who left or was removed earlier has a tombstone. Joining
		// again must unhide the chat, otherwise GetUserChats keeps it out of
		// the list and stops syncing its messages.
		return tx.Where("chat_id = ? AND user_id = ?", chatID, userID).
			Delete(&model.DeletedChat{}).Error
	})
}

// RemoveChatMember drops the membership and leaves a tombstone for the
// removed user.
//
// The tombstone is what tells a client that was offline during the removal
// that the chat is gone: without it the chat would stay in the local list
// forever, because the sync delta only carries the chats a user belongs to.
func (s *Store) RemoveChatMember(ctx context.Context, chatID, userID string) error {
	chat, err := s.GetChatE(ctx, chatID)
	if err != nil {
		return err
	}
	if chat == nil {
		return ErrChatNotFound
	}

	if chat.Type != chatTypeGroup && chat.Type != chatTypeChannel {
		return ErrRemoveFromPrivate
	}

	// The last-member guard lives inside the write transaction: checking the
	// snapshot above lets two concurrent removes from a two-member group
	// both see len==2 and empty the chat.
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var count int64
		if err := tx.Model(&ChatMember{}).Where("chat_id = ?", chatID).Count(&count).Error; err != nil {
			return err
		}

		if count == 0 {
			return ErrChatNotFound
		}

		if count <= 1 {
			return ErrRemoveLastMember
		}

		result := tx.Where("chat_id = ? AND user_id = ?", chatID, userID).Delete(&ChatMember{})
		if result.Error != nil {
			return result.Error
		}

		if result.RowsAffected == 0 {
			// Silently succeeding here made the service broadcast
			// "member removed" and a federation DELETE for someone who was
			// never in the group.
			return ErrNotMember
		}

		// A pin is per user: the removed member must not carry a row that
		// counts against the pin limit or resumes when they rejoin.
		if tx.Migrator().HasTable(&model.PinnedChat{}) {
			if err := tx.Where("chat_id = ? AND user_id = ?", chatID, userID).
				Delete(&model.PinnedChat{}).Error; err != nil {
				return err
			}
		}
		if err := revokeInvitesCreatedBy(tx, chatID, userID); err != nil {
			return err
		}

		return writeChatDeleteTombs(tx, chatID, []string{userID}, time.Now().UTC())
	})
}

// ReplaceChatMembers sets the membership of a chat to exactly the given
// list. It is used by the federation catch-up, where the peer is
// authoritative for the chat: a member that joined or left has to be applied
// even when the change happened while this server was offline.
//
// Every member that is dropped leaves a tombstone, the same way a local
// removal does: without it the chat of a removed member would stay in the
// local list forever, because the sync delta only carries the chats a user
// belongs to.
func (s *Store) ReplaceChatMembers(ctx context.Context, chatID string, members []string) error {
	wanted := make(map[string]struct{}, len(members))
	for _, memberID := range members {
		if memberID == "" {
			continue
		}

		wanted[memberID] = struct{}{}
	}

	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var chat model.Chat
		if err := tx.First(&chat, "id = ?", chatID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrChatNotFound
			}

			return err
		}

		var current []ChatMember
		if err := tx.Where("chat_id = ?", chatID).Find(&current).Error; err != nil {
			return err
		}

		removed := make([]string, 0, len(current))

		for _, member := range current {
			if _, ok := wanted[member.UserID]; ok {
				delete(wanted, member.UserID)
				continue
			}

			if err := tx.Where("chat_id = ? AND user_id = ?", chatID, member.UserID).
				Delete(&ChatMember{}).Error; err != nil {
				return err
			}

			removed = append(removed, member.UserID)
		}

		if len(wanted) > 0 {
			rows := make([]ChatMember, 0, len(wanted))
			added := make([]string, 0, len(wanted))
			readAt := time.Now().UTC()
			for memberID := range wanted {
				role := ""
				if chat.Type == chatTypeChannel {
					role = RoleSubscriber
				}
				rows = append(rows, ChatMember{ChatID: chatID, UserID: memberID, Role: role, LastReadAt: &readAt})
				added = append(added, memberID)
			}

			if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&rows).Error; err != nil {
				return err
			}

			// Catch-up can add a member who was removed while this server was
			// offline; the old tombstone must not hide the chat afterwards.
			if err := tx.Where("chat_id = ? AND user_id IN ?", chatID, added).
				Delete(&model.DeletedChat{}).Error; err != nil {
				return err
			}
		}

		// Catch-up can drop a member: their pin must not outlive the
		// membership the peer reports.
		if len(removed) > 0 && tx.Migrator().HasTable(&model.PinnedChat{}) {
			if err := tx.Where("chat_id = ? AND user_id IN ?", chatID, removed).
				Delete(&model.PinnedChat{}).Error; err != nil {
				return err
			}
		}

		return writeChatDeleteTombs(tx, chatID, removed, time.Now().UTC())
	})
}

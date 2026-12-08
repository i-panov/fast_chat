package store

import (
	"context"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"fast_chat/model"
)

// PinChat pins a chat for one user. The pin is idempotent: pinning an
// already pinned chat keeps the original instant, so the order of the pinned
// list does not change on a repeated request.
func (s *Store) PinChat(ctx context.Context, userID, chatID string) error {
	return s.db.WithContext(ctx).Clauses(clause.OnConflict{DoNothing: true}).
		Create(&model.PinnedChat{
			UserID:   userID,
			ChatID:   chatID,
			PinnedAt: time.Now().UTC(),
		}).Error
}

// PinChatLimited pins a chat only when the user has fewer than limit pins.
// The count and the insert run in one write transaction: _txlock=immediate
// serializes concurrent writers, so two simultaneous requests cannot both
// observe an empty slot. It reports false when the limit is already reached;
// re-pinning an existing chat still succeeds without consuming another slot.
func (s *Store) PinChatLimited(ctx context.Context, userID, chatID string, limit int) (bool, error) {
	pinned := false

	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var existing int64
		if err := tx.Model(&model.PinnedChat{}).
			Where("user_id = ? AND chat_id = ?", userID, chatID).
			Count(&existing).Error; err != nil {
			return err
		}

		if existing > 0 {
			pinned = true

			return nil
		}

		if limit > 0 {
			var count int64
			if err := tx.Model(&model.PinnedChat{}).
				Where("user_id = ?", userID).
				Count(&count).Error; err != nil {
				return err
			}

			if count >= int64(limit) {
				return nil
			}
		}

		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).
			Create(&model.PinnedChat{
				UserID:   userID,
				ChatID:   chatID,
				PinnedAt: time.Now().UTC(),
			}).Error; err != nil {
			return err
		}

		pinned = true

		return nil
	})

	return pinned, err
}

// IsChatHidden reports whether the user hid the chat. A hidden chat is absent
// from the list, so pinning it would consume one of the slots invisibly.
func (s *Store) IsChatHidden(ctx context.Context, chatID, userID string) (bool, error) {
	var count int64
	if err := s.db.WithContext(ctx).Model(&model.DeletedChat{}).
		Where("chat_id = ? AND user_id = ?", chatID, userID).
		Count(&count).Error; err != nil {
		return false, err
	}

	return count > 0, nil
}

// UnpinChat removes a user's pin. It is idempotent: unpinning a chat that is
// not pinned succeeds.
func (s *Store) UnpinChat(ctx context.Context, userID, chatID string) error {
	return s.db.WithContext(ctx).
		Where("user_id = ? AND chat_id = ?", userID, chatID).
		Delete(&model.PinnedChat{}).Error
}

// PinnedChatsByUser returns the chats pinned by a user and the instant of the
// pin. The map is keyed by chat id.
func (s *Store) PinnedChatsByUser(ctx context.Context, userID string) (map[string]time.Time, error) {
	var pins []model.PinnedChat
	if err := s.db.WithContext(ctx).Where("user_id = ?", userID).Find(&pins).Error; err != nil {
		return nil, err
	}

	out := make(map[string]time.Time, len(pins))
	for _, pin := range pins {
		out[pin.ChatID] = pin.PinnedAt
	}

	return out, nil
}

// CountPinnedChats returns how many chats the user has pinned.
func (s *Store) CountPinnedChats(ctx context.Context, userID string) (int, error) {
	var count int64
	if err := s.db.WithContext(ctx).Model(&model.PinnedChat{}).
		Where("user_id = ?", userID).Count(&count).Error; err != nil {
		return 0, err
	}

	return int(count), nil
}

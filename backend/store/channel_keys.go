package store

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"fast_chat/model"
)

// ErrChannelKeyStale means the submitted channel key version is not newer
// than the one already stored. Versions are monotonic: a device cannot roll
// the channel key back for subscribers and admins.
var ErrChannelKeyStale = errors.New("channel key version is not newer than the stored one")

// PutChannelKey stores a new channel key version. Versions are monotonic and
// a concurrent publication of the same version is rejected just like a stale
// one, so only one admin wins a rotation.
func (s *Store) PutChannelKey(ctx context.Context, key *model.ChannelKey) error {
	stored := *key
	if stored.CreatedAt.IsZero() {
		stored.CreatedAt = time.Now().UTC()
	} else {
		stored.CreatedAt = stored.CreatedAt.UTC()
	}

	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var chatCount int64
		if err := tx.Model(&model.Chat{}).Where("id = ?", stored.ChatID).Count(&chatCount).Error; err != nil {
			return err
		}
		if chatCount == 0 {
			return ErrChatNotFound
		}

		var latest model.ChannelKey
		err := tx.Where("chat_id = ?", stored.ChatID).Order("version DESC").First(&latest).Error
		switch {
		case err == nil && stored.Version <= latest.Version:
			return ErrChannelKeyStale
		case err != nil && !errors.Is(err, gorm.ErrRecordNotFound):
			return err
		}

		result := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&stored)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return ErrChannelKeyStale
		}

		return nil
	})
}

// ChannelKeys returns every key version of a channel ordered by version.
func (s *Store) ChannelKeys(ctx context.Context, chatID string) ([]model.ChannelKey, error) {
	var keys []model.ChannelKey
	if err := s.db.WithContext(ctx).Where("chat_id = ?", chatID).Order("version ASC").Find(&keys).Error; err != nil {
		return nil, err
	}

	return keys, nil
}

// LatestChannelKey returns the newest key version published for a channel.
func (s *Store) LatestChannelKey(ctx context.Context, chatID string) (*model.ChannelKey, bool) {
	key, err := s.LatestChannelKeyE(ctx, chatID)
	return key, err == nil && key != nil
}

// LatestChannelKeyE distinguishes "no key published yet" (nil, nil) from a
// storage failure.
//
//nolint:nilnil // a missing key is not a storage error
func (s *Store) LatestChannelKeyE(ctx context.Context, chatID string) (*model.ChannelKey, error) {
	var key model.ChannelKey
	err := s.db.WithContext(ctx).Where("chat_id = ?", chatID).Order("version DESC").First(&key).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &key, nil
}

// DeleteChannelKeys drops every key version of a deleted channel. The wrapped
// private halves must not outlive the chat.
func (s *Store) DeleteChannelKeys(ctx context.Context, chatID string) error {
	return s.db.WithContext(ctx).Where("chat_id = ?", chatID).Delete(&model.ChannelKey{}).Error
}

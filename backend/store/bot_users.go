package store

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"fast_chat/model"
)

// CreateBotUser inserts the synthetic user row that represents a bot. It has
// no session and cannot log in through the normal auth flow.
func (s *Store) CreateBotUser(ctx context.Context, user *model.User) error {
	return s.db.WithContext(ctx).Create(user).Error
}

// CreateBotAccount inserts the synthetic user and the bot profile in one
// transaction. Two separate inserts could leave an orphan users row (with
// is_bot=true) that permanently squats a username when the second insert
// fails.
func (s *Store) CreateBotAccount(ctx context.Context, user *model.User, bot *model.Bot) error {
	now := time.Now().UTC()
	if bot.CreatedAt.IsZero() {
		bot.CreatedAt = now
	}
	bot.UpdatedAt = now

	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var count int64
		if err := tx.Model(&model.Bot{}).Where("owner_id = ?", bot.OwnerID).Count(&count).Error; err != nil {
			return err
		}
		if count >= maxBotsPerOwnerStore {
			return ErrBotQuotaExceeded
		}
		if err := tx.Create(user).Error; err != nil {
			return err
		}

		return tx.Create(bot).Error
	})
}

// OpenBotChat atomically finds or creates the 1-1 chat between a user and a
// bot, stamps the bot metadata and the bot_chats lookup row in one
// transaction. A crash between the old three writes left a chat without
// BotID or a stale bot_chats mapping.
func (s *Store) OpenBotChat(ctx context.Context, userID, botID, encryptionMode string) (*model.Chat, error) {
	var result *model.Chat
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var bc model.BotChat
		if err := tx.Where("bot_id = ? AND user_id = ?", botID, userID).First(&bc).Error; err == nil {
			var chat model.Chat
			if err := tx.First(&chat, "id = ?", bc.ChatID).Error; err == nil {
				if err := tx.Where(colChatID+" = ? AND user_id = ?", chat.ID, userID).
					Delete(&model.DeletedChat{}).Error; err != nil {
					return err
				}
				result = &chat
				return nil
			}
		}
		// Find an existing private chat with the bot (e.g. from an older
		// interrupted open) before minting another one.
		var existing model.Chat
		err := tx.Table("chats").
			Joins("JOIN chat_members m1 ON m1.chat_id = chats.id AND m1.user_id = ?", userID).
			Joins("JOIN chat_members m2 ON m2.chat_id = chats.id AND m2.user_id = ?", botID).
			Where("chats.type = ?", chatTypePrivate).
			Where("(SELECT COUNT(*) FROM chat_members WHERE chat_id = chats.id) = 2").
			Order("chats.created_at ASC").
			First(&existing).Error
		if err == nil {
			if err := tx.Model(&model.Chat{}).Where("id = ?", existing.ID).
				Updates(map[string]any{"bot_id": botID, "bot_encryption_mode": encryptionMode}).Error; err != nil {
				return err
			}
			if err := tx.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: colBotID}, {Name: colUserID}},
				DoUpdates: clause.AssignmentColumns([]string{colChatID, "created_at"}),
			}).Create(&model.BotChat{BotID: botID, UserID: userID, ChatID: existing.ID, CreatedAt: time.Now().UTC()}).Error; err != nil {
				return err
			}
			if err := tx.Where(colChatID+" = ? AND user_id = ?", existing.ID, userID).
				Delete(&model.DeletedChat{}).Error; err != nil {
				return err
			}
			existing.BotID = botID
			existing.BotEncryptionMode = encryptionMode
			existing.Members = []string{userID, botID}
			result = &existing
			return nil
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		now := time.Now().UTC()
		chat := &model.Chat{
			ID: GenerateID(), Type: chatTypePrivate, BotID: botID,
			BotEncryptionMode: encryptionMode, CreatedAt: now,
		}
		if err := tx.Create(chat).Error; err != nil {
			return err
		}
		members := []ChatMember{
			{ChatID: chat.ID, UserID: userID, Role: RoleMember, LastReadAt: &now},
			{ChatID: chat.ID, UserID: botID, Role: RoleMember, LastReadAt: &now},
		}
		if err := tx.Create(&members).Error; err != nil {
			return err
		}
		if err := tx.Create(&model.BotChat{BotID: botID, UserID: userID, ChatID: chat.ID, CreatedAt: now}).Error; err != nil {
			return err
		}
		chat.Members = []string{userID, botID}
		result = chat
		return nil
	})
	return result, err
}

func (s *Store) SetChatBotID(ctx context.Context, chatID, botID string) error {
	return s.db.WithContext(ctx).Model(&model.Chat{}).
		Where("id = ?", chatID).Update("bot_id", botID).Error
}

func (s *Store) GetChatBotID(ctx context.Context, chatID string) (string, bool) {
	botID, err := s.GetChatBotIDE(ctx, chatID)
	return botID, err == nil && botID != ""
}

// GetChatBotIDE returns the bot id of a chat ("" when none) and surfaces a
// storage failure instead of treating it as a normal chat.
func (s *Store) GetChatBotIDE(ctx context.Context, chatID string) (string, error) {
	var botID string
	if err := s.db.WithContext(ctx).Model(&model.Chat{}).
		Select("bot_id").Where("id = ?", chatID).Scan(&botID).Error; err != nil {
		return "", err
	}
	return botID, nil
}

func (s *Store) SetChatBot(ctx context.Context, chatID, botID, encryptionMode string) error {
	return s.db.WithContext(ctx).Model(&model.Chat{}).
		Where("id = ?", chatID).
		Updates(map[string]any{"bot_id": botID, "bot_encryption_mode": encryptionMode}).Error
}

// ChatIDsByBotID lists chat ids where botID is the bot participant.
func (s *Store) ChatIDsByBotID(ctx context.Context, botID string) ([]string, error) {
	var ids []string
	err := s.db.WithContext(ctx).Model(&model.Chat{}).
		Where("bot_id = ?", botID).
		Pluck("id", &ids).Error
	return ids, err
}

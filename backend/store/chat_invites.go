package store

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"fast_chat/model"
)

var (
	ErrInviteNotFound   = errors.New("invite not found")
	ErrInviteRevoked    = errors.New("invite revoked")
	ErrInviteExpired    = errors.New("invite expired")
	ErrInviteExhausted  = errors.New("invite exhausted")
	ErrInviteNotChannel = errors.New("invites are for channels only")
)

// GenerateInviteToken returns a random, unguessable token for a join link.
func GenerateInviteToken() (string, error) {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}

	return base64.RawURLEncoding.EncodeToString(buf), nil
}

// CreateInvite persists a new invite for chatID. The caller validates that the
// chat is a channel and that the actor may manage it.
func (s *Store) CreateInvite(
	ctx context.Context,
	chatID, createdBy string,
	expiresAt *time.Time,
	maxUses *int,
) (*model.ChatInvite, error) {

	token, err := GenerateInviteToken()
	if err != nil {
		return nil, err
	}

	invite := &model.ChatInvite{
		Token:     token,
		ChatID:    chatID,
		CreatedBy: createdBy,
		CreatedAt: time.Now().UTC(),
		ExpiresAt: expiresAt,
		MaxUses:   maxUses,
	}

	if err := s.db.WithContext(ctx).Create(invite).Error; err != nil {
		return nil, err
	}

	return invite, nil
}

// ListInvites returns the active and revoked invites for a channel, newest first.
func (s *Store) ListInvites(ctx context.Context, chatID string) ([]model.ChatInvite, error) {
	var invites []model.ChatInvite
	if err := s.db.WithContext(ctx).
		Where("chat_id = ?", chatID).
		Order("created_at DESC").
		Find(&invites).Error; err != nil {
		return nil, err
	}

	return invites, nil
}

// GetInvite loads an invite by token.
func (s *Store) GetInvite(ctx context.Context, token string) (*model.ChatInvite, bool) {
	invite, err := s.GetInviteE(ctx, token)
	return invite, err == nil && invite != nil
}

// GetInviteE distinguishes a missing invite (nil, nil) from a storage
// failure.
//
//nolint:nilnil // a missing invite is not a storage error
func (s *Store) GetInviteE(ctx context.Context, token string) (*model.ChatInvite, error) {
	var invite model.ChatInvite
	err := s.db.WithContext(ctx).First(&invite, "token = ?", token).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &invite, nil
}

// RevokeInvite marks an invite revoked. It stays in the table so old links
// report "revoked" instead of "not found".
func (s *Store) RevokeInvite(ctx context.Context, token string) error {
	result := s.db.WithContext(ctx).Model(&model.ChatInvite{}).
		Where("token = ?", token).
		Update("revoked_at", time.Now().UTC())
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return ErrInviteNotFound
	}

	return nil
}

// UseInvite atomically checks the invite's validity, increments its use count
// and returns the chat id. Concurrent uses are serialized by the write
// transaction, so maxUses cannot be exceeded.
func (s *Store) UseInvite(ctx context.Context, token string) (string, error) {
	var chatID string
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var invite model.ChatInvite
		if err := tx.First(&invite, "token = ?", token).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrInviteNotFound
			}

			return err
		}

		if invite.RevokedAt != nil {
			return ErrInviteRevoked
		}
		if invite.ExpiresAt != nil && time.Now().UTC().After(*invite.ExpiresAt) {
			return ErrInviteExpired
		}
		if invite.MaxUses != nil && invite.Uses >= *invite.MaxUses {
			return ErrInviteExhausted
		}

		if err := tx.Model(&model.ChatInvite{}).
			Where("token = ?", token).
			UpdateColumn("uses", gorm.Expr("uses + 1")).Error; err != nil {
			return err
		}

		chatID = invite.ChatID

		return nil
	})
	if err != nil {
		return "", err
	}

	return chatID, nil
}

// ErrInviteUserBlocked is returned when the channel owner has blocked the
// invited user; the service maps it to its public ErrUserBlocked sentinel.
var ErrInviteUserBlocked = errors.New("invite user is blocked")

// AcceptInvite validates the invite and adds userID as a subscriber in one
// transaction. The old two-step UseInvite + AddChatMember path could consume
// an invite while the membership insert failed, and it skipped the owner's
// block check and the subscriber cap. An already-present member is returned
// without consuming another use (matching the service's idempotent join).
func (s *Store) AcceptInvite(ctx context.Context, token, userID string, maxMembers int) (string, error) {
	var chatID string
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var invite model.ChatInvite
		if err := tx.First(&invite, "token = ?", token).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrInviteNotFound
			}
			return err
		}
		if invite.RevokedAt != nil {
			return ErrInviteRevoked
		}
		if invite.ExpiresAt != nil && time.Now().UTC().After(*invite.ExpiresAt) {
			return ErrInviteExpired
		}

		var chat model.Chat
		if err := tx.First(&chat, "id = ?", invite.ChatID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrChatNotFound
			}
			return err
		}
		if chat.Type != chatTypeChannel {
			return ErrInviteNotChannel
		}
		chatID = chat.ID

		var exists int64
		if err := tx.Model(&ChatMember{}).
			Where("chat_id = ? AND user_id = ?", chat.ID, userID).
			Count(&exists).Error; err != nil {
			return err
		}
		if exists > 0 {
			return nil
		}
		if invite.MaxUses != nil && invite.Uses >= *invite.MaxUses {
			return ErrInviteExhausted
		}

		var blocked int64
		if err := tx.Model(&model.UserBlock{}).
			Where("(blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)",
				chat.OwnerID, userID, userID, chat.OwnerID).
			Count(&blocked).Error; err != nil {
			return err
		}
		if blocked > 0 {
			return ErrInviteUserBlocked
		}

		var members int64
		if err := tx.Model(&ChatMember{}).Where("chat_id = ?", chat.ID).Count(&members).Error; err != nil {
			return err
		}
		if maxMembers > 0 && members >= int64(maxMembers) {
			return ErrTooManyMembers
		}
		if err := tx.Model(&model.ChatInvite{}).
			Where("token = ?", token).
			UpdateColumn("uses", gorm.Expr("uses + 1")).Error; err != nil {
			return err
		}
		readAt := time.Now().UTC()
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).
			Create(&ChatMember{ChatID: chat.ID, UserID: userID, Role: RoleSubscriber, LastReadAt: &readAt}).Error; err != nil {
			return err
		}
		return tx.Where("chat_id = ? AND user_id = ?", chat.ID, userID).
			Delete(&model.DeletedChat{}).Error
	})
	if err != nil {
		return "", err
	}
	return chatID, nil
}

package store

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"time"

	"gorm.io/gorm"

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
	var invite model.ChatInvite
	if err := s.db.WithContext(ctx).First(&invite, "token = ?", token).Error; err != nil {
		return nil, false
	}

	return &invite, true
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

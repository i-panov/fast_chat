package store

import (
	"context"
	"time"

	"fast_chat/model"
)

// GetPeerKey loads the pinned key for a domain.
func (s *Store) GetPeerKey(ctx context.Context, domain string) (*model.PeerKey, bool) {
	var pk model.PeerKey
	if err := s.db.WithContext(ctx).First(&pk, "domain = ?", domain).Error; err != nil {
		return nil, false
	}

	return &pk, true
}

// SetPeerKey upserts a pinned key for a domain.
func (s *Store) SetPeerKey(ctx context.Context, domain, publicKey string) error {
	now := time.Now().UTC()
	pk := &model.PeerKey{Domain: domain, PublicKey: publicKey, PinnedAt: now}
	return s.db.WithContext(ctx).Save(pk).Error
}

// ListPeerKeys returns all pinned peer keys.
func (s *Store) ListPeerKeys(ctx context.Context) ([]model.PeerKey, error) {
	var out []model.PeerKey
	if err := s.db.WithContext(ctx).Find(&out).Error; err != nil {
		return nil, err
	}

	return out, nil
}

// DeletePeerKey removes a pinned key (forces re-TOFU on next contact).
func (s *Store) DeletePeerKey(ctx context.Context, domain string) error {
	return s.db.WithContext(ctx).Delete(&model.PeerKey{}, "domain = ?", domain).Error
}

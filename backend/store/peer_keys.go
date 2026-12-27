package store

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"

	"fast_chat/model"
)

const maxPeerKeys = 1000

// GetPeerKey loads the pinned key for a domain.
func (s *Store) GetPeerKey(ctx context.Context, domain string) (*model.PeerKey, bool) {
	pk, err := s.GetPeerKeyE(ctx, domain)
	return pk, err == nil && pk != nil
}

// GetPeerKeyE distinguishes a missing pin from a storage failure; a failed
// read must not be mistaken for "unpinned" and trigger a fresh TOFU pin.
//
//nolint:nilnil // a missing pin is not a storage error
func (s *Store) GetPeerKeyE(ctx context.Context, domain string) (*model.PeerKey, error) {
	var pk model.PeerKey
	err := s.db.WithContext(ctx).First(&pk, "domain = ?", domain).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &pk, nil
}

// setPeerKeyTx upserts a pinned key inside tx and keeps the table bounded so
// an anonymous flood of arbitrary peer domains cannot grow it without limit.
func setPeerKeyTx(tx *gorm.DB, domain, publicKey string) error {
	now := time.Now().UTC()
	pk := &model.PeerKey{Domain: domain, PublicKey: publicKey, PinnedAt: now}
	var exists int64
	if err := tx.Model(&model.PeerKey{}).Where("domain = ?", domain).Count(&exists).Error; err != nil {
		return err
	}
	if exists == 0 {
		var total int64
		if err := tx.Model(&model.PeerKey{}).Count(&total).Error; err != nil {
			return err
		}
		if total >= maxPeerKeys {
			var oldest model.PeerKey
			if err := tx.Order("pinned_at ASC").First(&oldest).Error; err == nil {
				if err := tx.Delete(&model.PeerKey{}, "domain = ?", oldest.Domain).Error; err != nil {
					return err
				}
			}
		}
	}
	return tx.Save(pk).Error
}

// SetPeerKey upserts a pinned key for a domain.
func (s *Store) SetPeerKey(ctx context.Context, domain, publicKey string) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		return setPeerKeyTx(tx, domain, publicKey)
	})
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

// SetPeerKeyWithAudit upserts a pinned key and records the audit entry in the
// same transaction, so an attributable admin action cannot commit without a
// trace.
func (s *Store) SetPeerKeyWithAudit(ctx context.Context, domain, publicKey string, audit *model.AdminAuditLog) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := setPeerKeyTx(tx, domain, publicKey); err != nil {
			return err
		}
		return insertAuditTx(tx, audit)
	})
}

// DeletePeerKeyWithAudit unpins a key and records the audit entry atomically.
func (s *Store) DeletePeerKeyWithAudit(ctx context.Context, domain string, audit *model.AdminAuditLog) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Delete(&model.PeerKey{}, "domain = ?", domain).Error; err != nil {
			return err
		}
		return insertAuditTx(tx, audit)
	})
}

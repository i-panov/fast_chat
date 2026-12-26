package store

import (
	"context"
	"time"

	"fast_chat/model"
)

func (s *Store) ListContactAliases(ctx context.Context, ownerID string) ([]model.ContactAlias, error) {
	var rows []model.ContactAlias
	err := s.db.WithContext(ctx).
		Where("owner_id = ?", ownerID).
		Order("contact_id ASC").
		Find(&rows).Error
	if err != nil {
		return nil, err
	}
	if rows == nil {
		rows = []model.ContactAlias{}
	}
	return rows, nil
}

func (s *Store) UpsertContactAlias(ctx context.Context, alias model.ContactAlias) error {
	alias.UpdatedAt = time.Now().UTC()
	return s.db.WithContext(ctx).Save(&alias).Error
}

func (s *Store) DeleteContactAlias(ctx context.Context, ownerID, contactID string) error {
	return s.db.WithContext(ctx).
		Where("owner_id = ? AND contact_id = ?", ownerID, contactID).
		Delete(&model.ContactAlias{}).Error
}

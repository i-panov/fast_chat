package store

import (
	"context"
	"errors"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"fast_chat/model"
)

const serverSettingsID = 1

// GetServerSettings returns the singleton settings row, or nil when the
// operator has never changed a setting. A missing row is not an error: the
// service falls back to the config file and built-in defaults.
func (s *Store) GetServerSettings(ctx context.Context) (*model.ServerSettings, error) {
	var settings model.ServerSettings
	err := s.db.WithContext(ctx).Where("id = ?", serverSettingsID).First(&settings).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		//nolint:nilnil // a missing settings row means no override, not a storage error
		return nil, nil
	}
	if err != nil {
		return nil, err
	}

	return &settings, nil
}

// SetServerSettings upserts the fixed singleton row (id = 1) and records the
// audit entry in the same transaction.
func (s *Store) SetServerSettings(ctx context.Context, settings model.ServerSettings, audit *model.AdminAuditLog) error {
	settings.ID = serverSettingsID
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.OnConflict{UpdateAll: true}).Create(&settings).Error; err != nil {
			return err
		}
		return insertAuditTx(tx, audit)
	})
}

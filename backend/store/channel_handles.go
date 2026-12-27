package store

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"fast_chat/model"
)

// ReserveChannelHandle records the retirement instant of a channel handle.
// Re-reserving the same handle refreshes reserved_at so a chain of renames
// keeps the most recent retirement time.
func (s *Store) ReserveChannelHandle(ctx context.Context, handle, chatID string, at time.Time) error {
	if handle == "" {
		return nil
	}
	if at.IsZero() {
		at = time.Now().UTC()
	} else {
		at = at.UTC()
	}
	reservation := model.ChannelHandleReservation{
		Handle:     handle,
		ChatID:     chatID,
		ReservedAt: at,
	}

	return s.db.WithContext(ctx).Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "handle"}},
		DoUpdates: clause.AssignmentColumns([]string{colChatID, "reserved_at"}),
	}).Create(&reservation).Error
}

// GetChannelHandleReservation returns the reservation row of a handle.
func (s *Store) GetChannelHandleReservation(ctx context.Context, handle string) (*model.ChannelHandleReservation, bool) {
	reservation, err := s.GetChannelHandleReservationE(ctx, handle)
	return reservation, err == nil && reservation != nil
}

// GetChannelHandleReservationE distinguishes a missing reservation from a
// storage error, so callers do not treat an outage as "handle is free".
//
//nolint:nilnil // a missing reservation is not a storage error
func (s *Store) GetChannelHandleReservationE(ctx context.Context, handle string) (*model.ChannelHandleReservation, error) {
	if handle == "" {
		return nil, nil
	}
	var reservation model.ChannelHandleReservation
	err := s.db.WithContext(ctx).Where("handle = ?", handle).First(&reservation).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &reservation, nil
}

// DeleteChannelHandleReservation removes a reservation, for example after the
// expired handle was claimed by a new channel.
func (s *Store) DeleteChannelHandleReservation(ctx context.Context, handle string) error {
	if handle == "" {
		return nil
	}

	return s.db.WithContext(ctx).Where("handle = ?", handle).Delete(&model.ChannelHandleReservation{}).Error
}

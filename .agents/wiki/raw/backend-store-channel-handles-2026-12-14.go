package store

import (
	"context"
	"time"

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
		DoUpdates: clause.AssignmentColumns([]string{"chat_id", "reserved_at"}),
	}).Create(&reservation).Error
}

// GetChannelHandleReservation returns the reservation row of a handle.
func (s *Store) GetChannelHandleReservation(ctx context.Context, handle string) (*model.ChannelHandleReservation, bool) {
	if handle == "" {
		return nil, false
	}
	var reservation model.ChannelHandleReservation
	if err := s.db.WithContext(ctx).Where("handle = ?", handle).First(&reservation).Error; err != nil {
		return nil, false
	}

	return &reservation, true
}

// DeleteChannelHandleReservation removes a reservation, for example after the
// expired handle was claimed by a new channel.
func (s *Store) DeleteChannelHandleReservation(ctx context.Context, handle string) error {
	if handle == "" {
		return nil
	}

	return s.db.WithContext(ctx).Where("handle = ?", handle).Delete(&model.ChannelHandleReservation{}).Error
}

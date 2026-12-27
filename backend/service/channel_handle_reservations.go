package service

import (
	"context"
	"time"

	"fast_chat/model"
)

// ChannelHandleReservationTTL is the policy for holding a retired channel
// handle: 30 days.
const ChannelHandleReservationTTL = model.ChannelHandleReservationTTL

// channelHandleReserved reports whether handle is still held by another
// channel after its retirement. An expired reservation is removed lazily and
// does not block the caller.
func (s *Service) channelHandleReserved(ctx context.Context, handle, currentChatID string) (bool, error) {
	if handle == "" {
		return false, nil
	}
	reservation, err := s.repos.Invites.GetChannelHandleReservationE(ctx, handle)
	if err != nil {
		return false, err
	}
	if reservation == nil {
		return false, nil
	}
	if !reservation.ReservedAt.IsZero() && time.Since(reservation.ReservedAt) >= ChannelHandleReservationTTL {
		if err := s.repos.Invites.DeleteChannelHandleReservation(ctx, handle); err != nil {
			return false, err
		}
		return false, nil
	}
	if currentChatID != "" && reservation.ChatID == currentChatID {
		// The old channel may reclaim its own retired handle before expiry.
		return false, nil
	}

	return true, nil
}

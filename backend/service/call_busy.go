package service

import (
	"context"

	"fast_chat/calls"
)

// mediaBusy reports whether userID already holds a live media session:
// a non-ended direct call (local or federated shadow, via CurrentCall)
// or any live group call except exceptChatID. Rejoining exceptChatID is
// idempotent and never counts as busy.
func (s *Service) mediaBusy(ctx context.Context, userID, exceptChatID string) bool {
	if s.calls != nil {
		if current, ok := s.CurrentCall(ctx, userID); ok && current.State != calls.StateEnded {
			return true
		}
	}
	return s.userInGroupCallExcept(ctx, userID, exceptChatID)
}

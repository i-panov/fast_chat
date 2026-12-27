package service

import (
	"context"
	"time"

	"fast_chat/sse"
)

// BroadcastUserStatus notifies all chat partners of a user's online status.
// Partners in a block with the user are skipped: presence must not reach
// someone who asked for no contact.
func (s *Service) BroadcastUserStatus(ctx context.Context, userID string, online bool) {
	chats := s.repos.Users.GetUserChats(ctx, userID)

	// lastSeenAt is durable session activity, not the instant of the
	// disconnect: a later sync must yield the same value or the header would
	// change its bucket on a refetch. Bots have no sessions and never carry
	// the field.
	var lastSeen time.Time
	if !online {
		user, err := s.repos.Users.GetUserByIDE(ctx, userID)
		if err != nil {
			log().Warn("failed to load user for presence broadcast", "userID", userID, "err", err)
		} else if user != nil && !user.IsBot {
			lastSeen = s.repos.Presence.LastSeenByUserIDs(ctx, []string{userID})[userID]
		}
	}

	// Only a direct-chat recipient may receive the instant. Computing this
	// per recipient instead of reordering the chats keeps a block in a
	// direct chat from silencing the group presence the recipient saw
	// before.
	blockedPeers := s.blockedPeerSet(ctx, userID)
	privateEligible := make(map[string]bool)
	blockedInPrivate := make(map[string]bool)
	for _, chat := range chats {
		if chat.Type != callChatTypePrivate {
			continue
		}
		for _, memberID := range chat.Members {
			if memberID == userID {
				continue
			}
			if _, blocked := blockedPeers[memberID]; blocked {
				blockedInPrivate[memberID] = true
			} else {
				privateEligible[memberID] = true
			}
		}
	}

	notified := make(map[string]bool)
	for _, chat := range chats {
		isPrivate := chat.Type == callChatTypePrivate
		for _, memberID := range chat.Members {
			if memberID == userID || notified[memberID] {
				continue
			}
			if isPrivate && blockedInPrivate[memberID] {
				// Do not mark the recipient: a shared group still delivers
				// the transition, just without the private instant.
				continue
			}
			eventData := map[string]any{
				keyUserID: userID,
				keyOnline: online,
			}
			if !online && privateEligible[memberID] && !lastSeen.IsZero() {
				eventData[keyLastSeenAt] = lastSeen
			}
			s.sendEvent(memberID, sse.Event{
				Event: eventUserStatusChanged,
				Data:  eventData,
			})
			notified[memberID] = true
		}
	}
}

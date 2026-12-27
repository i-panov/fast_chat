package service

import (
	"context"
	"time"

	"fast_chat/model"
	"fast_chat/sse"
)

func (s *Service) markChannelMessagesRead(
	ctx context.Context,
	chatID, userID string,
	messages []model.Message,
	validIDs []string,
	markAt time.Time,
) error {

	if len(validIDs) == 0 || markAt.IsZero() {
		return nil
	}
	counts, err := s.repos.Reads.MarkChannelMessagesRead(ctx, chatID, userID, markAt)
	if err != nil {
		return err
	}
	blocked := s.blockedPeerSet(ctx, userID)
	for idx := range messages {
		count, changed := counts[messages[idx].ID]
		authorID := messages[idx].FromID
		if !changed || authorID == "" || authorID == userID {
			continue
		}
		if _, hidden := blocked[authorID]; hidden {
			continue
		}
		s.sendEvent(authorID, sse.Event{
			Event: eventMessageViews,
			Data: map[string]any{
				keyMessageID: messages[idx].ID,
				keyChatID:    chatID,
				"viewCount":  count,
			},
		})
	}

	return nil
}

// MarkMessagesRead marks a batch of messages read by the user and notifies
// every distinct author (excluding self) with a read receipt.
func (s *Service) MarkMessagesRead(ctx context.Context, chatID, userID string, messageIDs []string) error {
	if len(messageIDs) == 0 || chatID == "" {
		return ErrReadInputRequired
	}

	if len(messageIDs) > 100 {
		return ErrTooManyReadIDs
	}

	// Get messages filtered by chat ID to verify ownership.
	messages, err := s.repos.Messages.GetMessagesByIDs(ctx, messageIDs, chatID)
	if err != nil {
		return err
	}

	validIDs := make([]string, len(messages))
	markAt := time.Time{}
	for i := range messages {
		validIDs[i] = messages[i].ID
		if messages[i].CreatedAt.After(markAt) {
			markAt = messages[i].CreatedAt
		}
	}

	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return err
	}
	if chat != nil && chat.Type == chatTypeChannel {
		return s.markChannelMessagesRead(ctx, chatID, userID, messages, validIDs, markAt)
	}

	// One instant for the stored row and the broadcast receipt: the client
	// compares the two.
	now := time.Now().UTC()

	if err := s.repos.Reads.MarkMessagesReadAt(ctx, validIDs, userID, now); err != nil {
		return err
	}

	// The chat list counts a message as unread until the member's read mark
	// passes it. Moving the mark to the newest message actually read (rather
	// than to now) keeps a message committed after this query unread, and an
	// empty batch does not clear the whole badge.
	if !markAt.IsZero() {
		if err := s.repos.Reads.SetChatLastRead(ctx, chatID, userID, markAt); err != nil {
			return err
		}
	}

	// Collect unique authors (excluding self and anyone in a block with the
	// reader): a read receipt is a signal, and a block must silence it too.
	blocked := s.blockedPeerSet(ctx, userID)
	authors := make(map[string]bool)
	for idx := range messages {
		if messages[idx].FromID == userID {
			continue
		}
		if _, hidden := blocked[messages[idx].FromID]; hidden {
			continue
		}
		authors[messages[idx].FromID] = true
	}

	for authorID := range authors {
		var authorMsgIDs []string
		for i := range messages {
			if messages[i].FromID == authorID {
				authorMsgIDs = append(authorMsgIDs, messages[i].ID)
			}
		}

		for _, msgID := range authorMsgIDs {
			s.sendEvent(authorID, sse.Event{
				Event: eventMessageRead,
				Data: map[string]any{
					keyMessageID: msgID,
					keyReaderID:  userID,
					keyReadAt:    now,
				},
			})
		}
	}

	return nil
}

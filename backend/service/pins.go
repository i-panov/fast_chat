package service

import (
	"context"
	"errors"

	"fast_chat/model"
	"fast_chat/sse"
)

// MaxPinnedChats bounds the pinned list per user. The client shows the pinned
// chats above the rest, so an unbounded list would turn the list back into an
// unordered feed.
const MaxPinnedChats = 5

// ErrTooManyPinnedChats is returned when the user already pinned MaxPinnedChats.
var ErrTooManyPinnedChats = errors.New("too many pinned chats")

// PinChat pins a chat for one user. The pin is per user and needs membership:
// a chat the user cannot open must not appear in their pinned list.
func (s *Service) PinChat(ctx context.Context, chatID, userID string) error {
	chat, ok := s.store.GetChat(ctx, chatID)
	if !ok || !IsMember(chat, userID) {
		return ErrChatNotFound
	}

	count, err := s.store.CountPinnedChats(ctx, userID)
	if err != nil {
		return err
	}

	if count >= MaxPinnedChats {
		// An already pinned chat keeps the limit satisfied; reporting an
		// error for a retry would make the client roll the pin back.
		pinned, pinnedErr := s.store.PinnedChatsByUser(ctx, userID)
		if pinnedErr != nil {
			return pinnedErr
		}
		if _, ok := pinned[chatID]; ok {
			return nil
		}

		return ErrTooManyPinnedChats
	}

	return s.store.PinChat(ctx, userID, chatID)
}

// UnpinChat removes a pin. It is idempotent: unpinning a chat that is not
// pinned succeeds.
func (s *Service) UnpinChat(ctx context.Context, chatID, userID string) error {
	return s.store.UnpinChat(ctx, userID, chatID)
}

// PinMessage pins a message in a chat and notifies all members.
func (s *Service) PinMessage(ctx context.Context, chat *model.Chat, messageID, userID string) error {
	if _, err := s.store.GetMessage(ctx, chat.ID, messageID); err != nil {
		return ErrMessageNotFound
	}
	if err := s.store.PinMessage(ctx, chat.ID, messageID, userID); err != nil {
		return err
	}
	s.broadcastPin(chat, messageID, true)

	return nil
}

func (s *Service) UnpinMessage(ctx context.Context, chat *model.Chat, messageID string) error {
	if err := s.store.UnpinMessage(ctx, chat.ID, messageID); err != nil {
		return err
	}
	s.broadcastPin(chat, messageID, false)

	return nil
}

func (s *Service) broadcastPin(chat *model.Chat, messageID string, pinned bool) {
	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{
			Event: eventChatPinned,
			Data: map[string]any{
				keyChatID:    chat.ID,
				keyMessageID: messageID,
				keyPinned:    pinned,
			},
		})
	}
}

// PinnedMessages returns the pinned messages of a chat with files, reactions
// and the read metadata of the requesting user.
func (s *Service) PinnedMessages(ctx context.Context, chat *model.Chat, userID string) ([]MessageWithStatus, error) {
	messages, err := s.store.GetPinnedMessages(ctx, chat.ID)
	if err != nil {
		return nil, err
	}
	return s.EnrichMessagesWithStatuses(ctx, messages, chat, userID, nil), nil
}

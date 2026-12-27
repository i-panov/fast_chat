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
	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return err
	}
	if chat == nil || !IsMember(chat, userID) {
		return ErrChatNotFound
	}

	// A hidden chat is missing from the list: pinning it would take one of
	// the five slots without giving the user anything to see.
	hidden, err := s.repos.Chats.IsChatHidden(ctx, chatID, userID)
	if err != nil {
		return err
	}

	if hidden {
		return ErrChatNotFound
	}

	pinned, err := s.repos.Chats.PinChatLimited(ctx, userID, chatID, MaxPinnedChats)
	if err != nil {
		return err
	}

	if !pinned {
		return ErrTooManyPinnedChats
	}

	return nil
}

// UnpinChat removes a pin. It is idempotent: unpinning a chat that is not
// pinned succeeds.
func (s *Service) UnpinChat(ctx context.Context, chatID, userID string) error {
	return s.repos.Chats.UnpinChat(ctx, userID, chatID)
}

// PinMessage pins a message in a chat and notifies all members.
func (s *Service) PinMessage(ctx context.Context, chat *model.Chat, messageID, userID string) error {
	if _, err := s.repos.Messages.GetMessage(ctx, chat.ID, messageID); err != nil {
		return ErrMessageNotFound
	}
	if err := s.repos.Pins.PinMessage(ctx, chat.ID, messageID, userID); err != nil {
		return err
	}
	s.broadcastPin(chat, messageID, true)

	return nil
}

func (s *Service) UnpinMessage(ctx context.Context, chat *model.Chat, messageID string) error {
	if err := s.repos.Pins.UnpinMessage(ctx, chat.ID, messageID); err != nil {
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
	messages, err := s.repos.Pins.GetPinnedMessages(ctx, chat.ID)
	if err != nil {
		return nil, err
	}
	return s.EnrichMessagesWithStatuses(ctx, messages, chat, userID, nil), nil
}

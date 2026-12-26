package service

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"fast_chat/federation"
	"fast_chat/model"
	"fast_chat/sse"
)

var ErrInvalidReaction = errors.New("invalid reaction")

const maxReactionRunes = 16

// AddReaction stores the user's emoji on a message and broadcasts the new
// aggregate to every chat member, each with their own "me" flag.
func (s *Service) AddReaction(
	ctx context.Context,
	chat *model.Chat,
	messageID, userID, emoji string,
) ([]model.ReactionSummary, error) {

	return s.toggleReaction(ctx, chat, messageID, userID, emoji, true)
}

func (s *Service) RemoveReaction(
	ctx context.Context,
	chat *model.Chat,
	messageID, userID, emoji string,
) ([]model.ReactionSummary, error) {

	return s.toggleReaction(ctx, chat, messageID, userID, emoji, false)
}

// ApplyFederatedReaction stores a reaction change relayed by a peer at the
// instant the source server recorded it. The timestamp lets a delayed retry
// lose against a newer opposite action instead of resurrecting old state.
func (s *Service) ApplyFederatedReaction(
	ctx context.Context,
	chat *model.Chat,
	messageID, userID, emoji string,
	add bool,
	at time.Time,
) ([]model.ReactionSummary, error) {

	emoji = strings.TrimSpace(emoji)
	if emoji == "" || utf8.RuneCountInString(emoji) > maxReactionRunes {
		return nil, ErrInvalidReaction
	}
	// A reaction is a way to reach the other side: a blocked pair must not
	// exchange them, exactly like messages, edits and typing.
	if err := s.ensureNotBlocked(ctx, chat, userID); err != nil {
		return nil, err
	}
	if _, err := s.repos.Messages.GetMessage(ctx, chat.ID, messageID); err != nil {
		return nil, ErrMessageNotFound
	}

	var err error
	if add {
		err = s.repos.Reactions.AddMessageReactionAt(ctx, messageID, userID, emoji, at)
	} else {
		err = s.repos.Reactions.RemoveMessageReactionAt(ctx, messageID, userID, emoji, at)
	}
	if err != nil {
		return nil, err
	}

	rows, err := s.repos.Reactions.GetMessageReactionRows(ctx, messageID)
	if err != nil {
		return nil, err
	}
	s.broadcastReactions(chat, messageID, rows)

	return reactionSummaries(rows, userID), nil
}

func (s *Service) toggleReaction(
	ctx context.Context,
	chat *model.Chat,
	messageID, userID, emoji string,
	add bool,
) ([]model.ReactionSummary, error) {

	emoji = strings.TrimSpace(emoji)
	if emoji == "" || utf8.RuneCountInString(emoji) > maxReactionRunes {
		return nil, ErrInvalidReaction
	}
	// A reaction is a way to reach the other side: a blocked pair must not
	// exchange them, exactly like messages, edits and typing.
	if err := s.ensureNotBlocked(ctx, chat, userID); err != nil {
		return nil, err
	}
	if _, err := s.repos.Messages.GetMessage(ctx, chat.ID, messageID); err != nil {
		return nil, ErrMessageNotFound
	}

	var err error
	if add {
		err = s.repos.Reactions.AddMessageReaction(ctx, messageID, userID, emoji)
	} else {
		err = s.repos.Reactions.RemoveMessageReaction(ctx, messageID, userID, emoji)
	}
	if err != nil {
		return nil, err
	}

	rows, err := s.repos.Reactions.GetMessageReactionRows(ctx, messageID)
	if err != nil {
		return nil, err
	}
	s.broadcastReactions(chat, messageID, rows)

	return reactionSummaries(rows, userID), nil
}

func (s *Service) broadcastReactions(chat *model.Chat, messageID string, rows []model.MessageReaction) {
	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{
			Event: eventMessageReactions,
			Data: map[string]any{
				keyChatID:    chat.ID,
				keyMessageID: messageID,
				keyReactions: reactionSummaries(rows, memberID),
			},
		})
	}
}

func reactionSummaries(rows []model.MessageReaction, viewerID string) []model.ReactionSummary {
	out := make([]model.ReactionSummary, 0, len(rows))
	for _, row := range rows {
		found := false
		for idx := range out {
			if out[idx].Emoji != row.Emoji {
				continue
			}
			out[idx].Count++
			if row.UserID == viewerID {
				out[idx].Me = true
			}
			found = true
			break
		}
		if !found {
			out = append(out, model.ReactionSummary{
				Emoji: row.Emoji,
				Count: 1,
				Me:    row.UserID == viewerID,
			})
		}
	}
	return out
}

// messageIDsOf lists the ids of the messages for the batched store lookups.
func messageIDsOf(messages []model.Message) []string {
	ids := make([]string, len(messages))
	for i := range messages {
		ids[i] = messages[i].ID
	}

	return ids
}

// attachReactions fills the reaction aggregates of a message page in one
// batched query.
func (s *Service) attachReactions(ctx context.Context, messages []model.Message, viewerID string) {
	if len(messages) == 0 {
		return
	}
	reactions, err := s.repos.Reactions.GetReactionsForMessages(ctx, messageIDsOf(messages), viewerID)
	if err != nil {
		return
	}
	for i := range messages {
		messages[i].Reactions = reactions[messages[i].ID]
	}
}

// RelayReaction forwards a reaction change to the other servers that hold the
// chat. exceptPeer skips the server the change came from, so an inbound relay
// is not echoed back.
func (s *Service) RelayReaction(
	ctx context.Context,
	chat *model.Chat,
	messageID, userID, emoji string,
	add bool,
	at time.Time,
	exceptPeer string,
) {

	if s == nil || s.cfg == nil || s.fed == nil || chat == nil {
		return
	}

	body := map[string]any{
		"userId": userID,
		"emoji":  emoji,
		"add":    add,
		"at":     at,
	}
	path := federation.Path("chats", chat.ID, "messages", messageID, "reactions")

	for _, domain := range s.RelayHolders(chat, exceptPeer) {
		s.queueFederation(ctx, domain, "POST", path, body)
	}
}

// reactionRowsFor loads the raw reaction rows of a message that carries an
// aggregate, so per-viewer summaries can be rebuilt without one query per
// member. A message without reactions needs none.
func (s *Service) reactionRowsFor(ctx context.Context, message *model.Message) ([]model.MessageReaction, bool) {
	if message == nil || len(message.Reactions) == 0 {
		return nil, false
	}

	rows, err := s.repos.Reactions.GetMessageReactionRows(ctx, message.ID)
	if err != nil {
		log().Warn("failed to reload reactions for the broadcast", "messageID", message.ID, "err", err)

		return nil, false
	}

	return rows, true
}

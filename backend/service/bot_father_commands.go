package service

import (
	"context"
	"strings"

	"fast_chat/model"
)

func botCommandArg(text string) string {
	fields := strings.Fields(text)
	if len(fields) < 2 {
		return ""
	}
	return strings.TrimPrefix(strings.ToLower(fields[1]), "@")
}

// HandleRootBotManagement handles /mybots, /token and /delete. /newbot stays
// in HandleRootBotCommand because it is stateful.
func (s *Service) HandleRootBotManagement(ctx context.Context, bot *model.Bot, chat *model.Chat, userID, text string) bool {
	lower := strings.ToLower(strings.TrimSpace(text))
	switch {
	case lower == "/mybots":
		view, markup := s.rootBotsView(ctx, userID)
		s.rootReply(ctx, bot.UserID, chat.ID, view, markup)

		return true
	case strings.HasPrefix(lower, "/token "):
		username := botCommandArg(text)
		token, err := s.RotateBotToken(ctx, userID, username)
		if err != nil {
			s.rootReply(ctx, bot.UserID, chat.ID, "Could not issue a token. Check that the bot exists and belongs to you.")

			return true
		}
		s.rootReplySecret(ctx, bot.UserID, chat.ID, rootTokenIssuedText(username, token))

		return true
	case strings.HasPrefix(lower, "/delete "):
		username := botCommandArg(text)
		if err := s.DeleteOwnedBot(ctx, userID, username); err != nil {
			s.rootReply(ctx, bot.UserID, chat.ID, "Could not delete the bot. Check the username.")

			return true
		}
		s.rootReply(ctx, bot.UserID, chat.ID, "Bot @"+username+" deleted. Its chats and history are kept.")

		return true
	}

	return false
}

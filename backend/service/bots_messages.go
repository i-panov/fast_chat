package service

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"fast_chat/federation"
	"fast_chat/internal/ids"
	"fast_chat/model"
	"fast_chat/sse"
	"fast_chat/store"
)

// GetBotByToken resolves a Bot API bearer token.
func (s *Service) GetBotByToken(ctx context.Context, token string) (*model.Bot, *model.User, bool) {
	bot, user, err := s.GetBotByTokenE(ctx, token)
	return bot, user, err == nil && bot != nil
}

// GetBotByTokenE resolves a Bot API token and distinguishes an unknown or
// disabled bot (nil, nil, nil) from a storage failure. A database outage must
// surface as 5xx instead of telling a healthy bot its token is invalid.
func (s *Service) GetBotByTokenE(ctx context.Context, token string) (*model.Bot, *model.User, error) {
	bot, err := s.repos.Bots.GetBotByTokenHashE(ctx, hashBotToken(token))
	if err != nil {
		return nil, nil, err
	}
	if bot == nil {
		return nil, nil, nil
	}
	user, err := s.repos.Users.GetUserByIDE(ctx, bot.UserID)
	if err != nil {
		return nil, nil, err
	}
	if user == nil || !user.IsBot || !bot.IsActive {
		return nil, nil, nil
	}
	// A banned owner must not regain Bot API access just because an admin
	// later re-enables the bot.
	owner, err := s.repos.Users.GetUserByIDE(ctx, bot.OwnerID)
	if err != nil {
		return nil, nil, err
	}
	if owner == nil || owner.Banned {
		return nil, nil, nil
	}
	return bot, user, nil
}

// PollBotUpdates implements long polling. A small DB poll is enough for the
// single-process SQLite deployment; a notifier can replace it later.
func (s *Service) botUpdateWaiter(botID string) chan struct{} {
	s.botUpdateMu.Lock()
	defer s.botUpdateMu.Unlock()
	if s.botUpdateWake == nil {
		s.botUpdateWake = make(map[string]chan struct{})
	}
	ch := s.botUpdateWake[botID]
	if ch == nil {
		ch = make(chan struct{}, 1)
		s.botUpdateWake[botID] = ch
	}
	return ch
}

func (s *Service) notifyBotUpdate(botID string) {
	s.botUpdateMu.Lock()
	ch := s.botUpdateWake[botID]
	s.botUpdateMu.Unlock()
	if ch == nil {
		return
	}
	select {
	case ch <- struct{}{}:
	default:
	}
}

// appendBotUpdate stores a bot update and wakes a waiting long poll.
func (s *Service) appendBotUpdate(ctx context.Context, botID, updateType, payload string) (*model.BotUpdate, error) {
	update, err := s.repos.Bots.AppendBotUpdate(ctx, botID, updateType, payload)
	if err == nil {
		s.notifyBotUpdate(botID)
	}
	return update, err
}

func (s *Service) PollBotUpdates(ctx context.Context, botID string, offset uint64, limit int, timeout time.Duration) ([]model.BotUpdate, error) {
	s.pruneBotDataOnce(ctx)
	if offset > 0 {
		if err := s.repos.Bots.DeleteBotUpdatesBefore(ctx, botID, offset); err != nil {
			log().Warn("failed to acknowledge bot updates", "botID", botID, "offset", offset, "err", err)
		}
	}
	if limit <= 0 || limit > 100 {
		limit = 100
	}
	if timeout > MaxBotPollTimeout {
		timeout = MaxBotPollTimeout
	}
	deadline := time.Now().Add(timeout)
	waiter := s.botUpdateWaiter(botID)
	// The wake channel delivers local updates immediately; the fallback ticker
	// keeps multi-process/edge cases working without a 10 Hz DB poll per bot.
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()

	for {
		updates, err := s.repos.Bots.GetBotUpdates(ctx, botID, offset, limit)
		if err != nil {
			return nil, err
		}
		if len(updates) > 0 || timeout <= 0 || time.Now().After(deadline) {
			return updates, nil
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-waiter:
		case <-ticker.C:
		}
	}
}

// SendBotMessage stores a plaintext bot message and pushes it to the human
// participant when offline.
func (s *Service) SendBotMessage(ctx context.Context, botID, chatID, text string, markup *model.InlineKeyboardMarkup) (*model.Message, error) {
	return s.sendBotMessage(ctx, botID, chatID, text, markup, false, "", nil, nil, "")
}

// SendBotEncryptedMessageWithID uses the client-generated message id, so the
// bot can bind its signature and AAD to the same id the server stores.
func (s *Service) SendBotEncryptedMessageWithID(
	ctx context.Context, botID, chatID, messageID, ciphertext, payload string,
) (*model.Message, error) {

	return s.sendBotMessage(ctx, botID, chatID, ciphertext, nil, true, payload, nil, nil, messageID)
}

func (s *Service) SendBotEncryptedMessageWithFilesID(
	ctx context.Context, botID, chatID, messageID, ciphertext, payload string, fileIDs []string,
) (*model.Message, error) {

	return s.sendBotMessage(ctx, botID, chatID, ciphertext, nil, true, payload, fileIDs, nil, messageID)
}

// SendBotMessageWithFiles attaches already-uploaded files to a bot message.
func (s *Service) SendBotMessageWithFiles(
	ctx context.Context, botID, chatID, text string,
	markup *model.InlineKeyboardMarkup, fileIDs []string,
	encrypted bool, payload string, location *model.Location,
) (*model.Message, error) {

	return s.sendBotMessage(ctx, botID, chatID, text, markup, encrypted, payload, fileIDs, location, "")
}

type federationEnqueuer interface {
	Post(ctx context.Context, remoteServer, path string, body any)
	Patch(ctx context.Context, remoteServer, path string, body any)
	Delete(ctx context.Context, remoteServer, path string)
}

func (s *Service) queueFederation(ctx context.Context, remoteServer, method, path string, body any) {
	// The outbox INSERT must survive a dropped client connection: the
	// operation is the durable half of the delivery guarantee.
	ctx = context.WithoutCancel(ctx)
	if fed, ok := s.fed.(federationEnqueuer); ok {
		switch method {
		case "POST":
			fed.Post(ctx, remoteServer, path, body)
		case "PATCH":
			fed.Patch(ctx, remoteServer, path, body)
		case "DELETE":
			fed.Delete(ctx, remoteServer, path)
		}
		return
	}
	if s.fed == nil {
		return
	}
	if _, err := s.fed.Request(ctx, method, s.fed.URL(remoteServer, path), body); err != nil {
		log().Warn("federated bot message failed", "err", err)
	}
}

//nolint:gocyclo,gocognit,cyclop,funlen,maintidx // bot send path covers plaintext, files, location and encrypted branches
func (s *Service) sendBotMessage(
	ctx context.Context,
	botID, chatID, text string,
	markup *model.InlineKeyboardMarkup,
	encrypted bool,
	payload string,
	fileIDs []string,
	location *model.Location,
	messageID string,
) (*model.Message, error) {

	// The encrypted message id is chosen by the bot and relayed to the peer
	// as a path segment on an edit or a deletion.
	if messageID != "" && !ids.ValidOpaqueID(messageID) {
		return nil, ErrMessageIDInvalid
	}

	bot, err := s.repos.Bots.GetBotE(ctx, botID)
	if err != nil {
		return nil, err
	}
	if bot == nil || !bot.IsActive {
		return nil, ErrBotNotActive
	}
	if bot.EncryptionMode == EncryptionModeE2EE {
		if !encrypted {
			return nil, ErrBotEncryptionRequired
		}
		if err := ValidateEncryptedPayload(true, payload); err != nil {
			return nil, err
		}
		if markup != nil || location != nil {
			return nil, ErrBotMarkupInvalid
		}
	} else if encrypted {
		return nil, ErrBotEncryptionForbidden
	}
	bc, err := s.repos.Bots.GetBotChatByChatIDE(ctx, chatID)
	if err != nil {
		return nil, err
	}
	channelMode := false
	if bc == nil || bc.BotID != botID {
		// A bot may also post into a channel where it is an admin. There is
		// no single recipient to block-check against, so the channel path
		// skips the block gate (subscribers block the bot through the
		// channel's own mechanisms).
		chat, err := s.repos.Chats.GetChatE(ctx, chatID)
		if err != nil {
			return nil, err
		}
		if chat == nil || chat.Type != chatTypeChannel {
			return nil, ErrChatNotFound
		}
		role := chat.Roles[botID]
		if role != store.RoleAdmin && role != store.RoleOwner {
			return nil, ErrChatNotFound
		}
		if chat.RemoteServer != "" {
			return nil, ErrChatNotFound
		}
		channelMode = true
		_ = chat
	}
	if !channelMode {
		// Blocking a bot is the user's only way to stop unsolicited messages;
		// the bot path must honour it just like a private user-to-user chat.
		if s.IsBlockedBetween(ctx, botID, bc.UserID) {
			return nil, ErrUserBlocked
		}
	}
	user, err := s.repos.Users.GetUserByIDE(ctx, botID)
	if err != nil {
		return nil, err
	}
	if user == nil {
		return nil, ErrUserNotFound
	}
	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if chat == nil {
		return nil, ErrChatNotFound
	}

	// Encryption mode gate for channels: a bot may only post into a channel
	// whose mode matches its own. An E2EE bot in a server-mode channel (or
	// vice versa) would produce unreadable posts.
	if channelMode {
		if bot.EncryptionMode == EncryptionModeE2EE && chat.EncryptionMode != ChannelModeE2EE {
			return nil, ErrBotEncryptionForbidden
		}
		if bot.EncryptionMode != EncryptionModeE2EE && chat.EncryptionMode == ChannelModeE2EE {
			return nil, ErrBotEncryptionRequired
		}
		if err := s.validateChannelMessagePayload(ctx, chat, encrypted, payload); err != nil {
			return nil, err
		}
	}
	text = strings.TrimSpace(text)
	maxLen := MaxMessageLen
	if encrypted {
		maxLen = EncryptedMaxLen
	}
	if utf8.RuneCountInString(text) > maxLen {
		return nil, ErrMessageTooLong
	}
	resolvedFiles, err := s.ResolveMessageFilesE(ctx, botID, fileIDs, nil)
	if err != nil {
		return nil, err
	}
	if encrypted && !s.filesEncrypted(ctx, resolvedFiles) {
		return nil, ErrBotEncryptionRequired
	}
	if len(resolvedFiles) > MaxMessageFiles {
		return nil, ErrTooManyFiles
	}
	if text == "" && len(resolvedFiles) == 0 && location == nil {
		return nil, ErrEmptyMessage
	}
	if location != nil && !ValidCoords(location.Lat, location.Lng) {
		return nil, ErrInvalidCoordinates
	}
	if encrypted && location != nil {
		return nil, ErrBotMarkupInvalid
	}
	if err := validateInlineKeyboard(markup); err != nil {
		return nil, err
	}
	msg, created, err := s.repos.Messages.AddMessage(ctx, chatID, "", botID, user.DisplayName, text, messageID, "", location, encrypted, payload)
	if err != nil {
		return nil, err
	}
	// Attachments and markup are idempotent: a retry whose first attempt
	// inserted the row but failed to attach files/markup must repair them.
	if len(resolvedFiles) > 0 {
		if err := s.repos.Messages.AddMessageFiles(ctx, msg.ID, resolvedFiles); err != nil &&
			(created || !errors.Is(err, store.ErrFileNotFound)) {

			return nil, err
		}
		files, _ := s.repos.Messages.GetMessageFiles(ctx, msg.ID) //nolint:errcheck // best-effort
		msg.Files = files
	}
	// Never overwrite a markup that a later edit may have set on a replay.
	if markup != nil && created {
		if err := s.repos.Messages.SetMessageReplyMarkup(ctx, msg.ID, markup); err != nil {
			return nil, err
		}
		msg.ReplyMarkup = markup
	}
	if created {
		// A bot message is still a new message: it must bring a hidden chat
		// back, otherwise the push arrives while the chat stays invisible.
		// Channel posts have no bot_chats row, so use the channel members.
		recipients := chat.Members
		if !channelMode {
			recipients = []string{bc.UserID}
		}
		for _, recipient := range recipients {
			if err := s.repos.Chats.ClearChatDeletes(ctx, chat.ID, recipient); err != nil {
				log().Warn("failed to unhide bot chat after a message", "chat", chat.ID, "err", err)
			}
			s.sendEvent(recipient, sse.Event{
				Event: eventNewMessage,
				Data:  maskChannelMessageForViewer(chat, recipient, msg),
			})
		}
		s.SendPushForMessageToMembers(ctx, chat, msg, "", "")
		if chat.RemoteServer != "" && s.fed != nil {
			s.queueFederation(ctx, chat.RemoteServer, "POST", federation.ChatMessagesPath(chat.ID, ""), map[string]any{
				"id": msg.ID, "fromId": botID, "fromNick": user.DisplayName,
				keyText: msg.Text, keyEncrypted: encrypted, keyEncryptedPayload: payload, keyFiles: msg.Files,
				keyLocation: location, keyReplyMarkup: markup,
			})
		}
	}
	return msg, nil
}

// AppendBotMessageUpdate queues a user message for the bot's getUpdates.
func (s *Service) filesEncrypted(ctx context.Context, fileIDs []string) bool {
	for _, id := range fileIDs {
		file, err := s.repos.Files.GetFile(ctx, id)
		if err != nil || !file.Encrypted {
			return false
		}
	}
	return true
}

func (s *Service) AppendBotMessageUpdate(ctx context.Context, chatID string, msg *model.Message) {
	bc, err := s.repos.Bots.GetBotChatByChatIDE(ctx, chatID)
	if err != nil {
		log().Warn("failed to load bot chat for message update", "chatID", chatID, "err", err)

		return
	}
	if bc == nil {
		return
	}
	from := map[string]any{
		"id": msg.FromID, "username": msg.FromNick, "display_name": msg.FromNick,
		"is_bot": false,
	}
	user, err := s.repos.Users.GetUserByIDE(ctx, msg.FromID)
	if err != nil {
		log().Warn("failed to load user for bot message update", "userID", msg.FromID, "err", err)
	} else if user != nil {
		from["username"] = user.Username
		from["display_name"] = user.DisplayName
		from["is_bot"] = user.IsBot
	}
	payload, err := json.Marshal(map[string]any{
		"update_id": 0,
		"message": map[string]any{
			"message_id":        msg.ID,
			"chat_id":           chatID,
			keyFrom:             from,
			keyText:             msg.Text,
			keyEncrypted:        msg.Encrypted,
			"encrypted_payload": msg.EncryptedPayload,
			keyLocation:         msg.Location,
			keyFiles:            msg.Files,
			"date":              msg.CreatedAt,
		},
	})
	if err != nil {
		return
	}
	if _, err := s.appendBotUpdate(ctx, bc.BotID, "message", string(payload)); err != nil {
		log().Warn("failed to append bot update", "err", err)
	}
}

func validateInlineKeyboard(markup *model.InlineKeyboardMarkup) error {
	if markup == nil {
		return nil
	}
	if len(markup.InlineKeyboard) > 8 {
		return ErrBotMarkupInvalid
	}
	for _, row := range markup.InlineKeyboard {
		if len(row) > 8 {
			return ErrBotMarkupInvalid
		}
		for _, button := range row {
			if button.Text == "" || len(button.Text) > 64 {
				return ErrBotMarkupInvalid
			}
			if button.CallbackData != "" && len(button.CallbackData) > 64 {
				return ErrBotMarkupInvalid
			}
			if button.CallbackData == "" && button.URL == "" {
				return ErrBotMarkupInvalid
			}
			if button.CallbackData != "" && button.URL != "" {
				return ErrBotMarkupInvalid
			}
			if button.URL != "" && !validInlineButtonURL(button.URL) {
				return ErrBotMarkupInvalid
			}
		}
	}
	return nil
}

// validInlineButtonURL bounds a button target and rejects control characters
// and spaces that would break URL parsing on the client.
func validInlineButtonURL(target string) bool {
	if len(target) > 2048 ||
		(!strings.HasPrefix(target, "http://") && !strings.HasPrefix(target, "https://")) ||
		strings.ContainsAny(target, " \t\r\n") {

		return false
	}
	for _, r := range target {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

//nolint:gocyclo,cyclop,gocognit // mode, markup, reply markup and federation share one edit path.
func (s *Service) EditBotMessage(
	ctx context.Context,
	botID, chatID, messageID, text string,
	markup *model.InlineKeyboardMarkup,
	encrypted bool,
	payload string,
) (*model.Message, error) {

	bc, err := s.repos.Bots.GetBotChatByChatIDE(ctx, chatID)
	if err != nil {
		return nil, err
	}
	channelMode := false
	if bc == nil || bc.BotID != botID {
		chat, err := s.repos.Chats.GetChatE(ctx, chatID)
		if err != nil {
			return nil, err
		}
		if chat == nil || chat.Type != chatTypeChannel {
			return nil, ErrChatNotFound
		}
		if chat.Roles[botID] != store.RoleAdmin && chat.Roles[botID] != store.RoleOwner {
			return nil, ErrChatNotFound
		}
		if chat.RemoteServer != "" {
			return nil, ErrBotAttachmentRemote
		}
		channelMode = true
	}
	msg, err := s.repos.Messages.GetMessage(ctx, chatID, messageID)
	if err != nil || msg.FromID != botID {
		return nil, ErrMessageNotFound
	}
	bot, err := s.repos.Bots.GetBotE(ctx, botID)
	if err != nil {
		return nil, err
	}
	if bot == nil || !bot.IsActive {
		return nil, ErrBotNotActive
	}
	if bot.EncryptionMode == EncryptionModeE2EE {
		if !encrypted {
			return nil, ErrBotEncryptionRequired
		}
		if err := ValidateEncryptedPayload(true, payload); err != nil {
			return nil, err
		}
		if markup != nil {
			return nil, ErrBotMarkupInvalid
		}
	} else if encrypted {
		return nil, ErrBotEncryptionForbidden
	}
	text = strings.TrimSpace(text)
	if text == "" {
		return nil, ErrEmptyMessage
	}
	maxLen := MaxMessageLen
	if encrypted {
		maxLen = EncryptedMaxLen
	}
	if utf8.RuneCountInString(text) > maxLen {
		return nil, ErrMessageTooLong
	}
	if err := validateInlineKeyboard(markup); err != nil {
		return nil, err
	}
	if channelMode {
		chat, err := s.repos.Chats.GetChatE(ctx, chatID)
		if err != nil {
			return nil, err
		}
		if chat == nil {
			return nil, ErrChatNotFound
		}
		if err := s.validateChannelMessagePayload(ctx, chat, encrypted, payload); err != nil {
			return nil, err
		}
	}
	if !encrypted {
		payload = ""
	}
	if err := s.repos.Messages.EditRawMessage(ctx, chatID, messageID, text, time.Now().UTC(), nil, false, &encrypted, &payload); err != nil {
		return nil, err
	}
	if err := s.repos.Messages.SetMessageReplyMarkup(ctx, messageID, markup); err != nil {
		return nil, err
	}
	updated, err := s.repos.Messages.GetMessage(ctx, chatID, messageID)
	if err != nil {
		return nil, err
	}
	if channelMode {
		chat, err := s.repos.Chats.GetChatE(ctx, chatID)
		if err != nil {
			return nil, err
		}
		if chat != nil {
			for _, memberID := range chat.Members {
				s.sendEvent(memberID, sse.Event{
					Event: eventMessageUpdated,
					Data:  maskChannelMessageForViewer(chat, memberID, &updated),
				})
			}
		}
	} else {
		s.sendEvent(bc.UserID, sse.Event{Event: eventMessageUpdated, Data: updated})
	}
	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		log().Warn("failed to load chat for federated bot edit", "chatID", chatID, "err", err)
	}
	if chat != nil && chat.RemoteServer != "" && s.fed != nil {
		s.queueFederation(ctx, chat.RemoteServer, "PATCH", federation.MessagePath(chatID, "", messageID), map[string]any{
			"text": text, keyEncrypted: encrypted, keyEncryptedPayload: payload,
			keyReplyMarkup: markup,
		})
	}
	return &updated, nil
}

func (s *Service) DeleteBotMessage(ctx context.Context, botID, chatID, messageID string) error {
	bc, err := s.repos.Bots.GetBotChatByChatIDE(ctx, chatID)
	if err != nil {
		return err
	}
	channelMode := false
	if bc == nil || bc.BotID != botID {
		chat, err := s.repos.Chats.GetChatE(ctx, chatID)
		if err != nil {
			return err
		}
		if chat == nil || chat.Type != chatTypeChannel {
			return ErrChatNotFound
		}
		if chat.Roles[botID] != store.RoleAdmin && chat.Roles[botID] != store.RoleOwner {
			return ErrChatNotFound
		}
		if chat.RemoteServer != "" {
			return ErrBotAttachmentRemote
		}
		channelMode = true
	}
	msg, err := s.repos.Messages.GetMessage(ctx, chatID, messageID)
	if err != nil || msg.FromID != botID {
		return ErrMessageNotFound
	}
	if err := s.repos.Messages.DeleteRawMessage(ctx, chatID, messageID); err != nil {
		return err
	}
	if channelMode {
		chat, err := s.repos.Chats.GetChatE(ctx, chatID)
		if err != nil {
			return err
		}
		if chat != nil {
			for _, memberID := range chat.Members {
				s.sendEvent(memberID, sse.Event{Event: eventMessageDeleted, Data: map[string]string{keyChatID: chatID, keyMessageID: messageID}})
			}
		}
	} else {
		s.sendEvent(bc.UserID, sse.Event{Event: eventMessageDeleted, Data: map[string]string{keyChatID: chatID, keyMessageID: messageID}})
	}
	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		log().Warn("failed to load chat for federated bot delete", "chatID", chatID, "err", err)
	}
	if chat != nil && chat.RemoteServer != "" && s.fed != nil {
		s.queueFederation(ctx, chat.RemoteServer, "DELETE", federation.MessagePath(chatID, "", messageID), nil)
	}
	return nil
}

type BotChatInfo struct {
	ID          string `json:"id"`
	Type        string `json:"type"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
}

func (s *Service) GetBotChat(ctx context.Context, botID, chatID string) (BotChatInfo, error) {
	bc, err := s.repos.Bots.GetBotChatByChatIDE(ctx, chatID)
	if err != nil {
		return BotChatInfo{}, err
	}
	if bc == nil || bc.BotID != botID {
		return BotChatInfo{}, ErrChatNotFound
	}
	user, err := s.repos.Users.GetUserByIDE(ctx, bc.UserID)
	if err != nil {
		return BotChatInfo{}, err
	}
	if user == nil {
		return BotChatInfo{}, ErrUserNotFound
	}
	return BotChatInfo{
		ID: chatID, Type: callChatTypePrivate, Username: user.Username, DisplayName: user.DisplayName,
	}, nil
}

func (s *Service) BotChatAction(ctx context.Context, botID, chatID, action string) error {
	bc, err := s.repos.Bots.GetBotChatByChatIDE(ctx, chatID)
	if err != nil {
		return err
	}
	if bc == nil || bc.BotID != botID {
		return ErrChatNotFound
	}
	// A blocked bot must not keep sending typing events either: they reach
	// the user over the same hub as messages.
	if s.IsBlockedBetween(ctx, botID, bc.UserID) {
		return ErrUserBlocked
	}
	if action != "typing" {
		return ErrBotActionInvalid
	}
	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return err
	}
	if chat == nil {
		return ErrChatNotFound
	}
	user, err := s.repos.Users.GetUserByIDE(ctx, botID)
	if err != nil {
		return err
	}
	if user == nil {
		return ErrUserNotFound
	}
	s.HandleTyping(ctx, chat, chatID, botID, user.DisplayName, true)
	return nil
}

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

// OpenBotChat creates or returns the 1-1 chat between a user and a bot.
func (s *Service) OpenBotChat(ctx context.Context, userID, username string) (ChatView, error) {
	username, ok := ParseBotUsername(username)
	if !ok {
		return ChatView{}, ErrBotUsernameInvalid
	}
	botUser, err := s.repos.Users.GetUserByIDE(ctx, username+":"+s.ServerDomain())
	if err != nil {
		return ChatView{}, err
	}
	if botUser == nil || !botUser.IsBot {
		return ChatView{}, ErrUserNotFound
	}
	if userID == botUser.ID {
		return ChatView{}, ErrBotSelfChat
	}
	bot, err := s.repos.Bots.GetBotE(ctx, botUser.ID)
	if err != nil {
		return ChatView{}, err
	}
	if bot == nil || !bot.IsActive {
		return ChatView{}, ErrBotNotActive
	}
	bc, err := s.repos.Bots.GetBotChatE(ctx, botUser.ID, userID)
	if err != nil {
		return ChatView{}, err
	}
	if bc != nil {
		chat, err := s.repos.Chats.GetChatE(ctx, bc.ChatID)
		if err != nil {
			return ChatView{}, err
		}
		if chat != nil {
			if err := s.repos.Chats.ClearChatDeletes(ctx, chat.ID, userID); err != nil {
				return ChatView{}, err
			}
			return s.EnrichChat(ctx, chat), nil
		}
	}
	// Validation, chat creation, bot metadata and the bot_chats lookup live
	// in one transaction: a failure mid-way must not strand a chat the bot
	// never answers in.
	chat, err := s.repos.Bots.OpenBotChat(ctx, userID, botUser.ID, bot.EncryptionMode)
	if err != nil {
		return ChatView{}, err
	}
	view := s.EnrichChat(ctx, chat)
	s.sendEvent(userID, sse.Event{Event: eventChatCreated, Data: view})
	return view, nil
}

func (s *Service) PruneBotData(ctx context.Context) error {
	return s.repos.Bots.PruneBotData(ctx, time.Now().UTC().Add(-7*24*time.Hour))
}

func (s *Service) SetBotEncryptionKey(ctx context.Context, botID, publicKey, identityPublicKey string) error {
	return s.SetBotEncryptionKeyWithSig(ctx, botID, publicKey, identityPublicKey, "")
}

// SetBotEncryptionKeyWithSig registers the bot key together with its account
// identity signature.
func (s *Service) SetBotEncryptionKeyWithSig(ctx context.Context, botID, publicKey, identityPublicKey, keyIdentitySig string) error {
	// Bots cannot rotate their key (checked below), so the version they are
	// expected to be at and the version written are always the same. The
	// store keeps both parameters for the account path, where they differ.
	expectedVersion := 1
	user, err := s.repos.Users.GetUserByIDE(ctx, botID)
	if err != nil {
		return err
	}
	if user != nil && user.KeyVersion >= 1 {
		expectedVersion = user.KeyVersion
	}
	bot, err := s.repos.Bots.GetBotE(ctx, botID)
	if err != nil {
		return err
	}
	if bot != nil && bot.EncryptionMode == EncryptionModeE2EE {
		user, err = s.repos.Users.GetUserByIDE(ctx, botID)
		if err != nil {
			return err
		}
		if user != nil && user.IdentityPublicKey != "" {
			if user.IdentityPublicKey != identityPublicKey {
				// Re-enabling with a different identity would make every
				// client that pinned the old key reject the bot's messages.
				return ErrBotKeysAlreadySet
			}
			if user.PublicKey == publicKey {
				// A retried request with the exact same keys is not a
				// rotation and must not inflate key_version.
				return nil
			}
			// Bots have no key history: rotating the encryption key would
			// make messages encrypted before recipients refresh their cached
			// pubkey permanently unreadable.
			return ErrBotKeysAlreadySet
		}
	}
	if err := s.repos.Bots.SetBotEncryptionKeyWithSig(
		ctx,
		botID,
		publicKey,
		identityPublicKey,
		keyIdentitySig,
		expectedVersion,
		expectedVersion,
	); err != nil {
		if errors.Is(err, store.ErrBotIdentityConflict) {
			return ErrBotKeysAlreadySet
		}
		return err
	}
	chatIDs, err := s.repos.Chats.ChatIDsByBotID(ctx, botID)
	if err != nil {
		return err
	}
	for _, chatID := range chatIDs {
		chat, err := s.repos.Chats.GetChatE(ctx, chatID)
		if err != nil {
			return err
		}
		if chat == nil {
			continue
		}
		view := s.EnrichChat(ctx, chat)
		for _, memberID := range chat.Members {
			s.sendEvent(memberID, sse.Event{Event: eventChatUpdated, Data: view})
		}
	}
	return nil
}

// CreateBotCallback records a button press and queues a callback_query update.
//
//nolint:dupl // small independent window limiter; sharing a helper is not worth coupling domains
func (s *Service) allowBotCallback(userID string) bool {
	const maxPerMinute = 30
	now := time.Now()
	cutoff := now.Add(-time.Minute)
	s.botCallbackMu.Lock()
	defer s.botCallbackMu.Unlock()
	if s.botCallbackRate == nil {
		s.botCallbackRate = make(map[string][]time.Time)
	}
	hits := s.botCallbackRate[userID]
	kept := hits[:0]
	for _, at := range hits {
		if at.After(cutoff) {
			kept = append(kept, at)
		}
	}
	if len(kept) >= maxPerMinute {
		s.botCallbackRate[userID] = kept
		return false
	}
	s.botCallbackRate[userID] = append(kept, now)
	return true
}

//nolint:gocyclo,cyclop // callback validation, master handling and update queueing share one path
func (s *Service) CreateBotCallback(ctx context.Context, userID, chatID, messageID, data string) (*model.BotCallbackQuery, error) {
	if !s.allowBotCallback(userID) {
		return nil, ErrBotCallbackRateLimited
	}
	bc, err := s.repos.Bots.GetBotChatByChatIDE(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if bc == nil || bc.UserID != userID {
		return nil, ErrChatNotFound
	}
	msg, err := s.repos.Messages.GetMessage(ctx, chatID, messageID)
	if err != nil || msg.FromID != bc.BotID {
		return nil, ErrMessageNotFound
	}
	if data == "" {
		return nil, ErrBotMarkupInvalid
	}
	if msg.Encrypted {
		// The markup lives inside the encrypted payload, so the server
		// cannot validate it; the bot validates the decrypted data.
		if len(data) > 256 || !strings.HasPrefix(data, "fcbenc:") {
			return nil, ErrBotMarkupInvalid
		}
	} else if len(data) > 64 || !plainCallbackDataValid(&msg, data) {
		return nil, ErrBotMarkupInvalid
	}
	query := &model.BotCallbackQuery{
		ID: ids.Generate(), BotID: bc.BotID, ChatID: chatID,
		MessageID: messageID, UserID: userID, Data: data, CreatedAt: time.Now().UTC(),
	}
	// The root bot has no external polling client, so its buttons are
	// handled in-process; queueing the update would leave it unanswered
	// forever.
	master, err := s.isMasterBotE(ctx, bc.BotID)
	if err != nil {
		return nil, err
	}
	if master {
		bot, err := s.repos.Bots.GetBotE(ctx, bc.BotID)
		if err != nil {
			return nil, err
		}
		if bot == nil || !bot.IsActive {
			return nil, ErrBotNotActive
		}
		// Persist the query so the returned id is truthful for clients that
		// later answer it; it is not queued in bot_updates because the root
		// bot has no poller.
		if err := s.repos.Bots.CreateBotCallbackQuery(ctx, query); err != nil {
			return nil, err
		}
		if err := s.HandleRootBotCallback(ctx, chatID, userID, messageID, data); err != nil {
			return nil, err
		}

		return query, nil
	}
	user, err := s.repos.Users.GetUserByIDE(ctx, userID)
	if err != nil {
		return nil, err
	}
	if user == nil {
		return nil, ErrUserNotFound
	}
	// A deleted bot is gone and a disabled one polls nothing: queueing the
	// press would make the button "work" while nothing ever answers it.
	bot, err := s.repos.Bots.GetBotE(ctx, bc.BotID)
	if err != nil {
		return nil, err
	}
	if bot == nil || !bot.IsActive {
		return nil, ErrBotNotActive
	}
	if err := s.repos.Bots.CreateBotCallbackQuery(ctx, query); err != nil {
		return nil, err
	}
	payload, err := json.Marshal(map[string]any{
		"update_id": 0,
		"callback_query": map[string]any{
			"id": query.ID, "chat_id": chatID, "message_id": messageID, "data": data,
			"from": map[string]any{"id": userID, "username": user.Username, "display_name": user.DisplayName},
		},
	})
	if err != nil {
		return nil, err
	}
	if _, err := s.appendBotUpdate(ctx, bc.BotID, "callback_query", string(payload)); err != nil {
		return nil, err
	}
	return query, nil
}

// plainCallbackDataValid reports whether data is one of the message's
// plaintext inline-keyboard buttons.
func plainCallbackDataValid(msg *model.Message, data string) bool {
	if msg == nil || msg.ReplyMarkup == nil {
		return false
	}

	for _, row := range msg.ReplyMarkup.InlineKeyboard {
		for _, button := range row {
			if button.CallbackData == data {
				return true
			}
		}
	}

	return false
}

// AnswerBotCallback records the bot's answer; v1 does not push it to the UI.
func (s *Service) AnswerBotCallback(
	ctx context.Context,
	botID, callbackID, text string,
	showAlert, encrypted bool,
	payload string,
) error {

	query, err := s.repos.Bots.GetBotCallbackQueryE(ctx, callbackID, botID)
	if err != nil {
		return err
	}
	if query == nil {
		return ErrMessageNotFound
	}
	// The user may have blocked the bot after pressing the button: the answer
	// travels to that user over SSE, so the block applies here as well.
	if s.IsBlockedBetween(ctx, botID, query.UserID) {
		return ErrUserBlocked
	}
	if utf8.RuneCountInString(text) > maxBotCallbackAnswerRunes {
		return ErrBotAnswerTooLong
	}
	bot, err := s.repos.Bots.GetBotE(ctx, botID)
	if err != nil {
		return err
	}
	if bot == nil || !bot.IsActive {
		return ErrBotNotActive
	}
	if bot.EncryptionMode == EncryptionModeE2EE {
		if text != "" && !encrypted {
			return ErrBotEncryptionRequired
		}
		if encrypted {
			if err := ValidateEncryptedPayload(true, payload); err != nil {
				return err
			}
		}
	} else if encrypted {
		return ErrBotEncryptionForbidden
	}
	if err := s.repos.Bots.AnswerBotCallbackQuery(ctx, callbackID, botID, text, showAlert); err != nil {
		return err
	}
	s.sendEvent(query.UserID, sse.Event{Event: eventBotCallbackAnswer, Data: map[string]any{
		"callbackQueryId":  callbackID,
		"text":             text,
		"showAlert":        showAlert,
		"encrypted":        encrypted,
		"encryptedPayload": payload,
		"botId":            query.BotID,
		keyChatID:          query.ChatID,
		"messageId":        query.MessageID,
	}})
	return nil
}

type DeviceKey struct {
	ID         string `json:"id"`
	PublicKey  string `json:"publicKey"`
	KeyVersion int    `json:"keyVersion"`
}

// ListUserDeviceKeys returns the account's master key. The name is kept for
// the Bot API shape; v3 keys messages to the account, not to a device.
func (s *Service) ListUserDeviceKeys(ctx context.Context, userID string) ([]DeviceKey, error) {
	remote := RemoteServerFromIDFor(userID, s.cfg.Federation.AllowPrivateAddresses)
	if remote != "" && remote != s.cfg.Server.Domain {
		if s.fed == nil {
			return nil, ErrUserNotFound
		}
		data, err := s.fed.Request(ctx, "GET", s.fed.URL(remote, federation.Path("users", userID, "public-key")), nil)
		if err != nil {
			var statusErr *federation.StatusError
			if errors.As(err, &statusErr) && statusErr.Status == 404 {
				return nil, ErrUserNotFound
			}
			return nil, err
		}
		var result struct {
			PublicKey        string `json:"publicKey"`
			MasterKeyVersion int    `json:"masterKeyVersion"`
		}
		if err := json.Unmarshal(data, &result); err != nil || result.PublicKey == "" {
			return nil, ErrUserNotFound
		}
		if _, err := DecodePublicKey(result.PublicKey); err != nil {
			return nil, ErrUserNotFound
		}
		if result.MasterKeyVersion < 1 {
			result.MasterKeyVersion = 1
		}
		return []DeviceKey{{
			ID: userID, PublicKey: result.PublicKey, KeyVersion: result.MasterKeyVersion,
		}}, nil
	}

	publicKey, _, version, ok := s.repos.Users.GetUserMasterKey(ctx, userID)
	if !ok {
		return nil, ErrUserNotFound
	}
	return []DeviceKey{{ID: userID, PublicKey: publicKey, KeyVersion: version}}, nil
}

func (s *Service) GetBotChatForUser(ctx context.Context, botID, userID string) (*model.BotChat, bool) {
	chat, err := s.GetBotChatForUserE(ctx, botID, userID)
	return chat, err == nil && chat != nil
}

func (s *Service) GetBotChatForUserE(ctx context.Context, botID, userID string) (*model.BotChat, error) {
	return s.repos.Bots.GetBotChatE(ctx, botID, userID)
}

// RunBotDataPrune periodically prunes expired bot callback/update rows even
// when no bot is polling; before this a quiet instance kept them forever.
func (s *Service) RunBotDataPrune(ctx context.Context, interval time.Duration) {
	s.pruneBotDataOnce(ctx)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.pruneBotDataOnce(ctx)
		}
	}
}

func (s *Service) pruneBotDataOnce(ctx context.Context) {
	s.botPruneMu.Lock()
	defer s.botPruneMu.Unlock()
	if time.Since(s.lastBotPrune) < time.Hour {
		return
	}
	s.lastBotPrune = time.Now()
	if err := s.PruneBotData(ctx); err != nil {
		log().Warn("bot data prune failed", "err", err)
	}
}

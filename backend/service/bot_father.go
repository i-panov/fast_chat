package service

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"time"

	"fast_chat/model"
	"fast_chat/sse"
	"fast_chat/store"
)

const (
	// MasterBotUsername is the public username of the built-in bot. The old
	// name is kept for the one-time identity migration.
	MasterBotUsername       = "root_bot"
	legacyMasterBotUsername = "fastchat_bot"
	masterBotDisplayName    = "Root Bot"

	rootCallbackNewBot = "root:newbot"
	rootCallbackMyBots = "root:mybots"
	rootCallbackHelp   = "root:help"
	rootCallbackCancel = "root:cancel"

	// Short callbacks carried by the bot list and the bot cards. The menu
	// buttons sent before the cards existed still carry the "root:" forms,
	// so both spellings are accepted.
	rootCallbackBotsList    = "mybots"
	rootBotPrefix           = "bot:"
	rootTokenAskPrefix      = "token_ask:"
	rootTokenConfirmPrefix  = "token_confirm:"
	rootDeleteAskPrefix     = "delete_ask:"
	rootDeleteConfirmPrefix = "delete_confirm:"

	// maxRootBotListRows keeps the bot list inside the eight-row inline
	// keyboard limit shared with the Bot API; the rest is served by the
	// /token and /delete commands.
	maxRootBotListRows = 7

	botStatusActive   = "active"
	botStatusDisabled = "disabled"

	// rootBackButton is the label shared by every back button of the cards.
	rootBackButton = "Back"
)

// rootTokenExpiredText replaces a one-time token where it was sent. Editing
// the message (instead of deleting it) keeps a visible trace of what happened
// to the token. It does not claim the old row was physically erased: SQLite
// may keep the bytes in free pages and in any backup taken meanwhile.
//
//nolint:gosec // not a credential: the placeholder that replaces a token.
const rootTokenExpiredText = "The token was removed from this message for privacy — use /token to issue a new one."

func (s *Service) masterBotUserID() string {
	return MasterBotUsername + ":" + s.ServerDomain()
}

func (s *Service) isMasterBotE(ctx context.Context, id string) (bool, error) {
	bot, err := s.repos.Bots.GetBotE(ctx, id)
	if err != nil {
		return false, err
	}
	return bot != nil && bot.IsMaster, nil
}

// rootMenu is the main inline keyboard of the built-in bot.
func rootMenu() *model.InlineKeyboardMarkup {
	return &model.InlineKeyboardMarkup{InlineKeyboard: [][]model.InlineKeyboardButton{
		{{Text: "Create a bot", CallbackData: rootCallbackNewBot}},
		{{Text: "My bots", CallbackData: rootCallbackMyBots}},
		{{Text: "Help", CallbackData: rootCallbackHelp}},
	}}
}

func rootCancelMenu() *model.InlineKeyboardMarkup {
	return &model.InlineKeyboardMarkup{InlineKeyboard: [][]model.InlineKeyboardButton{
		{{Text: "Cancel", CallbackData: rootCallbackCancel}},
	}}
}

// EnsureMasterBot creates the built-in root bot once and keeps it online:
// it lives in this process, so it is available for as long as the server is.
func (s *Service) EnsureMasterBot(ctx context.Context) (*model.Bot, *model.User, error) {
	userID := s.masterBotUserID()
	s.masterBotOnce.Do(func() {
		s.masterBotErr = s.repos.Bots.MigrateLegacyMasterBot(
			ctx,
			legacyMasterBotUsername+":"+s.ServerDomain(),
			userID,
			MasterBotUsername,
			masterBotDisplayName,
		)
	})
	if s.masterBotErr != nil {
		return nil, nil, s.masterBotErr
	}

	user, err := s.repos.Users.GetUserByIDE(ctx, userID)
	if err != nil {
		return nil, nil, err
	}
	if user != nil {
		if !user.IsBot {
			return nil, nil, store.ErrMasterBotNameTaken
		}
		bot, err := s.repos.Bots.GetBotE(ctx, userID)
		if err != nil {
			return nil, nil, err
		}
		if bot != nil {
			if !bot.IsMaster {
				return nil, nil, store.ErrMasterBotNameTaken
			}
			s.repos.Presence.SetPresence(userID, true)

			return bot, user, nil
		}
		// The account exists but the bot row is missing (partial restore):
		// repair it instead of failing on the unique username.
		bot, err = s.createMasterBotRow(ctx, userID)
		if err != nil {
			return nil, nil, err
		}
		s.repos.Presence.SetPresence(userID, true)

		return bot, user, nil
	}
	user = &model.User{
		ID: userID, Email: "bot+" + userID + "@bots.local",
		Username: MasterBotUsername, DisplayName: masterBotDisplayName, IsBot: true,
	}
	if err := s.repos.Bots.CreateBotUser(ctx, user); err != nil {
		// A concurrent boot may have inserted it; re-read.
		existing, lookupErr := s.repos.Users.GetUserByIDE(ctx, userID)
		if lookupErr != nil {
			return nil, nil, lookupErr
		}
		if existing != nil {
			bot, botErr := s.repos.Bots.GetBotE(ctx, userID)
			if botErr != nil {
				return nil, nil, botErr
			}
			if bot != nil {
				s.repos.Presence.SetPresence(userID, true)

				return bot, existing, nil
			}
		}
		return nil, nil, err
	}
	bot, err := s.createMasterBotRow(ctx, userID)
	if err != nil {
		return nil, nil, err
	}
	s.repos.Presence.SetPresence(userID, true)

	return bot, user, nil
}

func (s *Service) createMasterBotRow(ctx context.Context, userID string) (*model.Bot, error) {
	_, hash, prefix := newBotToken()
	bot := &model.Bot{
		UserID: userID, TokenHash: hash, TokenPrefix: prefix,
		EncryptionMode: EncryptionModeServer, IsActive: true, IsMaster: true,
	}
	if err := s.repos.Bots.CreateBot(ctx, bot, nil); err != nil {
		return nil, err
	}

	return bot, nil
}

// HandleRootBotCommand processes a message sent to the master bot.
func (s *Service) HandleRootBotCommand(ctx context.Context, chat *model.Chat, msg *model.Message) {
	// The in-process root bot does not go through the Bot API token check;
	// an admin disable must stop it as well.
	activeBot, err := s.repos.Bots.GetBotE(ctx, chat.BotID)
	if err != nil {
		log().Warn("failed to load root bot before dispatch", "chatID", chat.ID, "err", err)

		return
	}
	if activeBot == nil || !activeBot.IsActive {
		return
	}
	bot, _, err := s.EnsureMasterBot(ctx)
	if err != nil || chat.BotID != bot.UserID {
		return
	}
	text := strings.TrimSpace(msg.Text)
	lower := strings.ToLower(text)

	if strings.HasPrefix(lower, "/cancel") {
		s.cancelRootFlow(ctx, bot.UserID, chat.ID, msg.FromID)

		return
	}
	if strings.HasPrefix(lower, "/newbot") {
		s.startRootNewBot(ctx, bot.UserID, chat.ID, msg.FromID)

		return
	}
	if s.HandleRootBotManagement(ctx, bot, chat, msg.FromID, text) {
		return
	}
	if strings.HasPrefix(lower, "/start") {
		// A new dialog: an abandoned /newbot flow must not turn the next
		// arbitrary message into a username.
		s.clearRootState(ctx, msg.FromID)
		s.rootReply(ctx, bot.UserID, chat.ID, rootGreeting(), rootMenu())

		return
	}
	if strings.HasPrefix(lower, "/help") {
		s.rootReply(ctx, bot.UserID, chat.ID, rootGreeting(), rootMenu())

		return
	}
	state, err := s.repos.Bots.GetBotFatherStateE(ctx, msg.FromID)
	if err != nil {
		log().Warn("failed to load bot father state", "userID", msg.FromID, "err", err)
		s.rootReply(ctx, bot.UserID, chat.ID,
			"Unknown command. Use the buttons below.", rootMenu())

		return
	}
	if state == nil {
		s.rootReply(ctx, bot.UserID, chat.ID,
			"Unknown command. Use the buttons below.", rootMenu())

		return
	}
	// The only stateful step is the username: the display name is set by the
	// bot itself through the Bot API, so creation is a single message.
	if state.Step != "newbot_username" {
		// A state left behind by an older flow would otherwise swallow the
		// message without a reply.
		s.clearRootState(ctx, msg.FromID)
		s.rootReply(ctx, bot.UserID, chat.ID,
			"Unknown command. Use the buttons below.", rootMenu())

		return
	}

	created, err := s.CreateBot(ctx, msg.FromID, text, "")
	if err != nil {
		// Never paste a raw database error into the chat: map the known
		// rejections to the action the user can take.
		s.rootReply(ctx, bot.UserID, chat.ID, botCreateErrorMessage(err), rootCancelMenu())

		return
	}
	s.clearRootState(ctx, msg.FromID)
	s.rootReplySecret(ctx, bot.UserID, chat.ID,
		"Bot created: @"+created.Username+
			". Set its display name from your bot with `setDisplayName`.\n"+
			"Token (shown once, removed from this message in a minute):\n"+created.Token)
}

func rootGreeting() string {
	return "Hi! I'm Root Bot. I can create bots for you and show the ones you already have."
}

// HandleRootBotCallback runs the inline button of the built-in bot in-process:
// the root bot has no external long-polling client that could receive the
// callback update. messageID is the message the button belongs to: the
// dialog edits it in place instead of appending a message per tap.
func (s *Service) HandleRootBotCallback(ctx context.Context, chatID, userID, messageID, data string) error {
	bot, _, err := s.EnsureMasterBot(ctx)
	if err != nil {
		return err
	}

	switch {
	case data == rootCallbackNewBot:
		s.startRootNewBot(ctx, bot.UserID, chatID, userID)
	case data == rootCallbackMyBots || data == rootCallbackBotsList:
		text, markup := s.rootBotsView(ctx, userID)
		s.rootShow(ctx, bot.UserID, chatID, messageID, text, markup)
	case data == rootCallbackHelp:
		s.rootShow(ctx, bot.UserID, chatID, messageID, rootGreeting(), rootMenu())
	case data == rootCallbackCancel:
		s.cancelRootFlow(ctx, bot.UserID, chatID, userID)
	case strings.HasPrefix(data, rootBotPrefix):
		s.rootBotCardReply(ctx, bot.UserID, chatID, messageID, userID, strings.TrimPrefix(data, rootBotPrefix))
	case strings.HasPrefix(data, rootTokenAskPrefix):
		s.rootTokenAsk(ctx, bot.UserID, chatID, messageID, userID, strings.TrimPrefix(data, rootTokenAskPrefix))
	case strings.HasPrefix(data, rootTokenConfirmPrefix):
		s.rootTokenConfirm(ctx, bot.UserID, chatID, messageID, userID, strings.TrimPrefix(data, rootTokenConfirmPrefix))
	case strings.HasPrefix(data, rootDeleteAskPrefix):
		s.rootDeleteAsk(ctx, bot.UserID, chatID, messageID, userID, strings.TrimPrefix(data, rootDeleteAskPrefix))
	case strings.HasPrefix(data, rootDeleteConfirmPrefix):
		s.rootDeleteConfirm(ctx, bot.UserID, chatID, messageID, userID, strings.TrimPrefix(data, rootDeleteConfirmPrefix))
	default:
		s.rootShow(ctx, bot.UserID, chatID, messageID,
			"Unknown action. Use the buttons below.", rootMenu())
	}

	return nil
}

func (s *Service) startRootNewBot(ctx context.Context, botID, chatID, userID string) {
	if err := s.repos.Bots.SetBotFatherState(ctx, &model.BotFatherState{
		UserID: userID, Step: "newbot_username",
	}); err != nil {
		log().Warn("root bot state failed", "err", err)
	}
	s.rootReply(ctx, botID, chatID,
		"Which username? It must end with _bot, for example weather_bot.", rootCancelMenu())
}

func (s *Service) cancelRootFlow(ctx context.Context, botID, chatID, userID string) {
	state, err := s.repos.Bots.GetBotFatherStateE(ctx, userID)
	if err != nil {
		log().Warn("failed to load bot father state", "userID", userID, "err", err)

		return
	}
	if state == nil {
		s.rootReply(ctx, botID, chatID,
			"Nothing to cancel. Use the buttons below.", rootMenu())

		return
	}
	s.clearRootState(ctx, userID)
	s.rootReply(ctx, botID, chatID, "Cancelled.", rootMenu())
}

func (s *Service) clearRootState(ctx context.Context, userID string) {
	if err := s.repos.Bots.DeleteBotFatherState(ctx, userID); err != nil {
		log().Warn("root bot state cleanup failed", "err", err)
	}
}

// rootBotsView renders the owned bots as one button per bot. The text names
// the bots too, so the message stays useful when the keyboard is clipped by
// the row limit.
func (s *Service) rootBotsView(ctx context.Context, userID string) (string, *model.InlineKeyboardMarkup) {
	bots, err := s.repos.Bots.ListBotsByOwner(ctx, userID)
	if err != nil {
		return "Could not load your bots.", rootMenu()
	}
	if len(bots) == 0 {
		return "You have no bots yet. Use Create a bot.", rootMenu()
	}

	rows := make([][]model.InlineKeyboardButton, 0, len(bots)+1)
	var builder strings.Builder
	builder.WriteString("Your bots:")

	for idx := range bots {
		user, err := s.repos.Users.GetUserByIDE(ctx, bots[idx].UserID)
		if err != nil {
			log().Warn("failed to load bot user for root view", "userID", bots[idx].UserID, "err", err)

			continue
		}
		if user == nil {
			continue
		}

		status := botStatusActive
		if !bots[idx].IsActive {
			status = botStatusDisabled
		}

		builder.WriteString("\n@")
		builder.WriteString(user.Username)
		builder.WriteString(" — ")
		builder.WriteString(status)

		if len(rows) < maxRootBotListRows {
			rows = append(rows, []model.InlineKeyboardButton{{
				Text:         "@" + user.Username + " · " + status,
				CallbackData: rootBotPrefix + user.Username,
			}})
		}
	}

	if len(rows) == 0 {
		return "You have no bots yet. Use Create a bot.", rootMenu()
	}
	if len(bots) > len(rows) {
		builder.WriteString("\nShowing ")
		builder.WriteString(strconv.Itoa(len(rows)))
		builder.WriteString(" of ")
		builder.WriteString(strconv.Itoa(len(bots)))
		builder.WriteString("; use /token or /delete with a username.")
	}

	rows = append(rows, []model.InlineKeyboardButton{{Text: "Create a bot", CallbackData: rootCallbackNewBot}})

	return builder.String(), &model.InlineKeyboardMarkup{InlineKeyboard: rows}
}

// ownedBot resolves a username the caller owns. It is the single ownership
// check behind every card action, so a crafted callback cannot reach somebody
// else's bot.
func (s *Service) ownedBot(ctx context.Context, ownerID, username string) (*model.Bot, *model.User, bool) {
	username, ok := ParseBotUsername(username)
	if !ok {
		return nil, nil, false
	}

	bot, err := s.repos.Bots.GetBotE(ctx, username+":"+s.ServerDomain())
	if err != nil {
		log().Warn("failed to load owned bot", "username", username, "err", err)

		return nil, nil, false
	}
	if bot == nil || bot.OwnerID != ownerID {
		return nil, nil, false
	}

	user, err := s.repos.Users.GetUserByIDE(ctx, bot.UserID)
	if err != nil {
		log().Warn("failed to load owned bot user", "botID", bot.UserID, "err", err)

		return nil, nil, false
	}
	if user == nil {
		return nil, nil, false
	}

	return bot, user, true
}

// rootBotCard renders the screen of one bot: state, display name and the
// management actions.
func (s *Service) rootBotCard(ctx context.Context, ownerID, username string) (string, *model.InlineKeyboardMarkup, bool) {
	bot, user, ok := s.ownedBot(ctx, ownerID, username)
	if !ok {
		return "", nil, false
	}

	status := botStatusActive
	if !bot.IsActive {
		status = botStatusDisabled
	}

	text := "@" + user.Username + " — " + status + "\nDisplay name: " + user.DisplayName
	markup := &model.InlineKeyboardMarkup{InlineKeyboard: [][]model.InlineKeyboardButton{
		{{Text: "New token", CallbackData: rootTokenAskPrefix + user.Username}},
		{{Text: "Delete bot", CallbackData: rootDeleteAskPrefix + user.Username}},
		{{Text: rootBackButton, CallbackData: rootCallbackBotsList}},
	}}

	return text, markup, true
}

func (s *Service) rootBotCardReply(ctx context.Context, botID, chatID, messageID, userID, username string) {
	text, markup, ok := s.rootBotCard(ctx, userID, username)
	if !ok {
		s.rootShow(ctx, botID, chatID, messageID, "Bot not found. Use My bots.", rootMenu())

		return
	}

	s.rootShow(ctx, botID, chatID, messageID, text, markup)
}

func (s *Service) rootTokenAsk(ctx context.Context, botID, chatID, messageID, userID, username string) {
	_, user, ok := s.ownedBot(ctx, userID, username)
	if !ok {
		s.rootShow(ctx, botID, chatID, messageID, "Bot not found. Use My bots.", rootMenu())

		return
	}

	text := "Revoke the current token and issue a new one? The old token stops working immediately."
	markup := &model.InlineKeyboardMarkup{InlineKeyboard: [][]model.InlineKeyboardButton{
		{{Text: "Revoke and issue", CallbackData: rootTokenConfirmPrefix + user.Username}},
		{{Text: rootBackButton, CallbackData: rootBotPrefix + user.Username}},
	}}

	s.rootShow(ctx, botID, chatID, messageID, text, markup)
}

func (s *Service) rootTokenConfirm(ctx context.Context, botID, chatID, messageID, userID, username string) {
	username, ok := ParseBotUsername(username)
	if !ok {
		s.rootShow(ctx, botID, chatID, messageID, "Bot not found. Use My bots.", rootMenu())

		return
	}

	token, err := s.RotateBotToken(ctx, userID, username)
	if err != nil {
		s.rootShow(ctx, botID, chatID, messageID,
			"Could not issue a token. Check that the bot exists and belongs to you.", rootMenu())

		return
	}

	// The confirmation screen has served its purpose: put the card back and
	// send the token as a separate, expiring message.
	if text, markup, found := s.rootBotCard(ctx, userID, username); found {
		s.rootShow(ctx, botID, chatID, messageID, text, markup)
	}
	s.rootReplySecret(ctx, botID, chatID, rootTokenIssuedText(username, token))
}

func (s *Service) rootDeleteAsk(ctx context.Context, botID, chatID, messageID, userID, username string) {
	_, user, ok := s.ownedBot(ctx, userID, username)
	if !ok {
		s.rootShow(ctx, botID, chatID, messageID, "Bot not found. Use My bots.", rootMenu())

		return
	}

	text := "Delete @" + user.Username + "? Chats and message history stay."
	markup := &model.InlineKeyboardMarkup{InlineKeyboard: [][]model.InlineKeyboardButton{
		{{Text: "Delete bot", CallbackData: rootDeleteConfirmPrefix + user.Username}},
		{{Text: rootBackButton, CallbackData: rootBotPrefix + user.Username}},
	}}

	s.rootShow(ctx, botID, chatID, messageID, text, markup)
}

func (s *Service) rootDeleteConfirm(ctx context.Context, botID, chatID, messageID, userID, username string) {
	username, ok := ParseBotUsername(username)
	if !ok {
		s.rootShow(ctx, botID, chatID, messageID, "Bot not found. Use My bots.", rootMenu())

		return
	}

	if err := s.DeleteOwnedBot(ctx, userID, username); err != nil {
		s.rootShow(ctx, botID, chatID, messageID,
			"Could not delete the bot. Check that it exists and belongs to you.", rootMenu())

		return
	}

	s.rootShow(ctx, botID, chatID, messageID,
		"Bot @"+username+" deleted. Its chats and history are kept.", rootMenu())
}

func rootTokenIssuedText(username, token string) string {
	return "New token for @" + username + " (shown once, removed from this message in a minute). " +
		"The previous token has been revoked — restart your bot with this one:\n" + token
}

// botCreateErrorMessage turns a CreateBot rejection into a sentence the user
// can act on. Raw errors (database, driver) never reach the chat.
func botCreateErrorMessage(err error) string {
	switch {
	case errors.Is(err, ErrBotUsernameInvalid):
		return "That username is not valid. It must end with _bot, for example weather_bot."
	case errors.Is(err, ErrBotUsernameTaken):
		return "That username is already taken. Try another one."
	case errors.Is(err, ErrBotUsernameReserved):
		return "That username is reserved."
	case errors.Is(err, ErrBotQuotaExceeded):
		return "You have reached the bot limit. Delete or reuse an existing bot."
	case errors.Is(err, ErrBotDisplayNameInvalid):
		return "That display name is not valid. Use 1-64 characters without control characters."
	case errors.Is(err, ErrUserNotFound):
		return "Your account could not be found."
	default:
		return "Could not create the bot. Try again later."
	}
}

func (s *Service) rootReply(ctx context.Context, botID, chatID, text string, markups ...*model.InlineKeyboardMarkup) {
	var markup *model.InlineKeyboardMarkup
	if len(markups) > 0 {
		markup = markups[0]
	}
	if _, err := s.SendBotMessage(ctx, botID, chatID, text, markup); err != nil {
		log().Warn("root bot reply failed", "err", err)
	}
}

// rootShow renders a root-bot screen in place of the message the button was
// pressed on. A message that cannot be edited (deleted, federated chat, an
// old callback) falls back to a new reply.
func (s *Service) rootShow(ctx context.Context, botID, chatID, messageID, text string, markup *model.InlineKeyboardMarkup) {
	if messageID != "" {
		_, err := s.EditBotMessage(ctx, botID, chatID, messageID, text, markup, false, "")
		if err == nil {
			return
		}
		// A deleted message or a federated chat is expected: the fallback
		// reply is the right answer. Anything else (a DB error, an oversized
		// text) means the screen quietly degraded to a second message, and
		// that must be visible.
		if !errors.Is(err, ErrMessageNotFound) && !errors.Is(err, ErrBotAttachmentRemote) {
			log().Warn("failed to render root bot screen in place",
				"chat", chatID, "message", messageID, "err", err)
		}
	}
	s.rootReply(ctx, botID, chatID, text, markup)
}

// oneTimeTokenTTL controls how long a one-time bot token stays in the chat
// history. It is a variable so tests do not have to wait a minute.
var oneTimeTokenTTL = time.Minute

// rootReplySecret sends a one-time secret (a bot token) and overwrites the
// message after oneTimeTokenTTL. The bot profile stores only the token hash; a
// plaintext token in the chat history would otherwise leak through every
// backup, every database dump and every synced device.
func (s *Service) rootReplySecret(ctx context.Context, botID, chatID, text string) {
	msg, err := s.SendBotMessage(ctx, botID, chatID, text, rootMenu())
	if err != nil {
		log().Warn("root bot reply failed", "err", err)

		return
	}

	// Durable cleanup: the expiry is stored on the message row, so a restart
	// or a disabled bot cannot leave the token in the database forever.
	if err := s.repos.Messages.SetMessageSecretExpiry(ctx, msg.ID, time.Now().Add(oneTimeTokenTTL)); err != nil {
		log().Warn("failed to mark a one-time bot token message for expiry", "err", err)
	}

	// The timer outlives the request, so the request cancellation must not
	// abort the rewrite; the background work keeps its own deadline. The TTL
	// is captured here, not read inside the goroutine: a test that shortens it
	// must not race with a timer of an earlier message.
	go s.expireRootSecret(context.WithoutCancel(ctx), botID, chatID, msg.ID, oneTimeTokenTTL)
}

// expireRootSecret replaces the token message with a placeholder. Deleting it
// would leave clients with a dangling message and no explanation; the edit
// also propagates as a regular message_updated event.
func (s *Service) expireRootSecret(ctx context.Context, botID, chatID, messageID string, ttl time.Duration) {
	timer := time.NewTimer(ttl)
	defer timer.Stop()

	<-timer.C

	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	if _, err := s.EditBotMessage(ctx, botID, chatID, messageID, rootTokenExpiredText, rootMenu(), false, ""); err != nil {
		if !errors.Is(err, ErrMessageNotFound) && !errors.Is(err, store.ErrMessageNotFound) {
			log().Warn("failed to expire a one-time bot token message", "chatID", chatID, "err", err)
		}
		return
	}
	if err := s.repos.Messages.ClearMessageSecretExpiry(ctx, messageID); err != nil {
		log().Warn("failed to clear a one-time bot token expiry marker", "err", err)
	}
}

// ExpireSecretMessagesOnce redacts every expired one-time secret message and
// broadcasts the placeholder. It is called periodically and on startup, so a
// crash or a disabled bot cannot leave a token readable.
func (s *Service) ExpireSecretMessagesOnce(ctx context.Context) {
	rows, err := s.repos.Messages.ExpireSecretMessages(ctx, time.Now().UTC(), rootTokenExpiredText)
	if err != nil {
		log().Warn("failed to redact expired one-time messages", "err", err)
		return
	}
	for i := range rows {
		updated, err := s.repos.Messages.GetMessage(ctx, rows[i].ChatID, rows[i].ID)
		if err != nil {
			continue
		}
		chat, err := s.repos.Chats.GetChatE(ctx, updated.ChatID)
		if err != nil {
			log().Warn("failed to load chat for secret message broadcast", "chatID", updated.ChatID, "err", err)

			continue
		}
		if chat == nil {
			continue
		}
		for _, memberID := range chat.Members {
			s.sendEvent(memberID, sse.Event{Event: eventMessageUpdated, Data: maskChannelMessageForViewer(chat, memberID, &updated)})
		}
	}
}

// RunSecretExpiry redacts expired one-time secret messages until ctx ends.
func (s *Service) RunSecretExpiry(ctx context.Context, interval time.Duration) {
	s.ExpireSecretMessagesOnce(ctx)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.ExpireSecretMessagesOnce(ctx)
		}
	}
}

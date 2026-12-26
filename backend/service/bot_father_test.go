package service

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"fast_chat/model"
	"fast_chat/sse"
	"fast_chat/store"
)

func TestMasterBotMigratesLegacyIdentity(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	legacyID := legacyMasterBotUsername + ":" + s.ServerDomain()
	owner, _ := newAdminUser(t, s, "alice")

	legacy := &model.User{
		ID: legacyID, Email: "bot+legacy@bots.local",
		Username: legacyMasterBotUsername, DisplayName: "Fast Chat Bot", IsBot: true,
	}
	if err := s.repos.Bots.CreateBotUser(ctx, legacy); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Bots.CreateBot(ctx, &model.Bot{
		UserID: legacyID, TokenHash: "legacy-hash", TokenPrefix: "legacy",
		EncryptionMode: EncryptionModeServer, IsActive: true, IsMaster: true,
	}, nil); err != nil {
		t.Fatal(err)
	}
	chat, err := s.repos.Chats.CreateChat(ctx, owner.ID, legacyID, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Chats.SetChatBot(ctx, chat.ID, legacyID, EncryptionModeServer); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Bots.CreateBotChat(ctx, legacyID, owner.ID, chat.ID); err != nil {
		t.Fatal(err)
	}
	msg, _, err := s.repos.Messages.AddMessage(ctx, chat.ID, "", legacyID, "bot", "hello", "m1", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.testDB().WithContext(ctx).Create(&model.MessageReadStatus{
		MessageID: msg.ID, UserID: legacyID, Status: "read", ReadAt: time.Now().UTC(),
	}).Error; err != nil {
		t.Fatal(err)
	}

	if _, _, err := s.EnsureMasterBot(ctx); err != nil {
		t.Fatal(err)
	}

	newID := s.masterBotUserID()
	if _, ok := s.repos.Users.GetUserByID(ctx, legacyID); ok {
		t.Fatal("legacy bot user survived the rename")
	}
	user, ok := s.repos.Users.GetUserByID(ctx, newID)
	if !ok || user.Username != MasterBotUsername || user.DisplayName != masterBotDisplayName {
		t.Fatalf("new bot user = %+v ok=%v", user, ok)
	}
	if bot, ok := s.repos.Bots.GetBot(ctx, newID); !ok || !bot.IsMaster {
		t.Fatalf("new bot = %+v ok=%v", bot, ok)
	}
	if renamed, ok := s.repos.Chats.GetChat(ctx, chat.ID); !ok || renamed.BotID != newID {
		t.Fatalf("chat after rename = %+v ok=%v", renamed, ok)
	}
	if _, ok := s.repos.Bots.GetBotChat(ctx, newID, owner.ID); !ok {
		t.Fatal("bot chat was not moved to the new id")
	}
	if moved, err := s.repos.Messages.GetMessage(ctx, chat.ID, msg.ID); err != nil || moved.FromID != newID {
		t.Fatalf("message after rename = %+v err=%v", moved, err)
	}
	var read model.MessageReadStatus
	if err := s.testDB().WithContext(ctx).
		Where("message_id = ? AND user_id = ?", msg.ID, newID).
		First(&read).Error; err != nil {
		t.Fatalf("read status was not migrated: %v", err)
	}
}

func TestMasterBotRefusesNameTakenByAnotherAccount(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	if _, err := s.repos.Users.CreateUser(
		ctx, "human@example.test", MasterBotUsername, s.ServerDomain(), time.Hour,
	); err != nil {
		t.Fatal(err)
	}

	if _, _, err := s.EnsureMasterBot(ctx); !errors.Is(err, store.ErrMasterBotNameTaken) {
		t.Fatalf("err = %v, want ErrMasterBotNameTaken", err)
	}
}

func TestMasterBotRefusesAnotherUsersBotWithTheName(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, _ := newAdminUser(t, s, "alice")
	takenID := MasterBotUsername + ":" + s.ServerDomain()

	squatter := &model.User{
		ID: takenID, Email: "squatter@example.test", Username: MasterBotUsername,
		DisplayName: "Squatter", IsBot: true,
	}
	if err := s.repos.Bots.CreateBotUser(ctx, squatter); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Bots.CreateBot(ctx, &model.Bot{
		UserID: takenID, OwnerID: owner.ID, TokenHash: "squatter-hash", TokenPrefix: "squat",
		EncryptionMode: EncryptionModeServer, IsActive: true, IsMaster: false,
	}, nil); err != nil {
		t.Fatal(err)
	}

	if _, _, err := s.EnsureMasterBot(ctx); !errors.Is(err, store.ErrMasterBotNameTaken) {
		t.Fatalf("err = %v, want ErrMasterBotNameTaken", err)
	}
}

func TestBotNamesOfTheBuiltInBotAreReserved(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, _ := newAdminUser(t, s, "alice")

	for _, username := range []string{MasterBotUsername, legacyMasterBotUsername} {
		if _, err := s.CreateBot(ctx, owner.ID, username, "Taken"); !errors.Is(err, ErrBotUsernameReserved) {
			t.Fatalf("CreateBot(%q) err = %v, want ErrBotUsernameReserved", username, err)
		}
	}
}

func TestPresenceEventsStayOrderedAgainstAnExpiredSweep(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, _ := newAdminUser(t, s, "alice")
	created, err := s.CreateBot(ctx, owner.ID, "weather_bot", "Weather")
	if err != nil {
		t.Fatal(err)
	}
	// The status broadcast only reaches accounts that share a chat with the
	// bot: open one, exactly as a client would before seeing the dot.
	if _, err := s.OpenBotChat(ctx, owner.ID, "weather_bot"); err != nil {
		t.Fatal(err)
	}

	rec := &presenceOrderRecorder{svc: s, bot: created.Bot}
	s.events = rec

	s.TouchBotActivity(ctx, created.Bot)
	if len(rec.snapshot()) != 1 {
		t.Fatalf("the online transition was not broadcast: %v", rec.snapshot())
	}

	// While the sweep announces the expiry, a live bot touches the API. The
	// transition and its event must be one critical section: the touch may
	// not complete inside the sweep (that is what let a stale offline event
	// land last before), and its online event must be the last one.
	done := make(chan struct{})
	rec.onFirstOffline = func() {
		go func() {
			defer close(done)
			rec.svc.TouchBotActivity(context.Background(), rec.bot)
		}()
		select {
		case <-done:
			rec.mu.Lock()
			rec.touchCompletedInsideSweep = true
			rec.mu.Unlock()
		case <-time.After(100 * time.Millisecond):
		}
	}
	s.ExpireInactiveBots(ctx, time.Now().UTC().Add(BotOnlineWindow+time.Minute), BotOnlineWindow)
	<-done

	rec.mu.Lock()
	completedInside, events := rec.touchCompletedInsideSweep, append([]bool(nil), rec.onlines...)
	rec.mu.Unlock()

	if completedInside {
		t.Fatal("the sweep released its lock before finishing the offline broadcast")
	}
	if !s.repos.Presence.IsOnline(created.User.ID) {
		t.Fatal("a live bot ended offline in the store")
	}
	if len(events) == 0 || events[len(events)-1] != true {
		t.Fatalf("event order = %v, want the last one online", events)
	}
}

type presenceOrderRecorder struct {
	mu                        sync.Mutex
	onlines                   []bool
	svc                       *Service
	bot                       *model.Bot
	fired                     bool
	touchCompletedInsideSweep bool
	onFirstOffline            func()
}

func (r *presenceOrderRecorder) Send(_ string, event sse.Event) {
	if event.Event != "user_status_changed" {
		return
	}

	online := false
	if data, ok := event.Data.(map[string]any); ok {
		online, _ = data["online"].(bool)
	}
	r.mu.Lock()
	r.onlines = append(r.onlines, online)
	firstOffline := !online && !r.fired
	if firstOffline {
		r.fired = true
	}
	hook := r.onFirstOffline
	r.mu.Unlock()

	if firstOffline && hook != nil {
		hook()
	}
}

func (r *presenceOrderRecorder) snapshot() []bool {
	r.mu.Lock()
	defer r.mu.Unlock()

	return append([]bool(nil), r.onlines...)
}

func TestBotPollTimeoutStaysBelowThePresenceWindow(t *testing.T) {
	if MaxBotPollTimeout >= BotOnlineWindow {
		t.Fatalf("MaxBotPollTimeout=%v must be below BotOnlineWindow=%v", MaxBotPollTimeout, BotOnlineWindow)
	}
}

func TestExternalBotPresenceExpires(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, _ := newAdminUser(t, s, "alice")
	created, err := s.CreateBot(ctx, owner.ID, "weather_bot", "Weather")
	if err != nil {
		t.Fatal(err)
	}

	s.TouchBotActivity(ctx, created.Bot)
	if !s.repos.Presence.IsOnline(created.User.ID) {
		t.Fatal("bot is not online after an API request")
	}

	// The root bot lives in-process and must never expire.
	_, rootUser, err := s.EnsureMasterBot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !s.repos.Presence.IsOnline(rootUser.ID) {
		t.Fatal("root bot is not online")
	}

	s.ExpireInactiveBots(ctx, time.Now().UTC().Add(BotOnlineWindow+time.Minute), BotOnlineWindow)
	if s.repos.Presence.IsOnline(created.User.ID) {
		t.Fatal("inactive external bot stayed online")
	}
	if !s.repos.Presence.IsOnline(rootUser.ID) {
		t.Fatal("root bot expired")
	}
}

//nolint:gocyclo // one scenario covers the menu, callback, cancel and help paths.
func TestRootBotMenuButtonsAndCancel(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, _ := newAdminUser(t, s, "alice")
	if _, _, err := s.EnsureMasterBot(ctx); err != nil {
		t.Fatal(err)
	}
	view, err := s.OpenBotChat(ctx, owner.ID, MasterBotUsername)
	if err != nil {
		t.Fatal(err)
	}
	chat, ok := s.repos.Chats.GetChat(ctx, view.ID)
	if !ok {
		t.Fatal("chat missing")
	}
	bot, _, err := s.EnsureMasterBot(ctx)
	if err != nil {
		t.Fatal(err)
	}

	s.HandleRootBotCommand(ctx, chat, &model.Message{FromID: owner.ID, Text: "/start"})
	// The reply is the last bot message; fetch it through the chat page.
	messages, _, _, err := s.repos.Messages.GetMessagesPaginatedE(ctx, chat.ID, 10, "")
	if err != nil {
		t.Fatal(err)
	}
	var menu *model.Message
	for i := range messages {
		if messages[i].FromID == bot.UserID && messages[i].ReplyMarkup != nil {
			menu = &messages[i]
		}
	}
	if menu == nil {
		t.Fatal("greeting has no inline keyboard")
	}
	if len(menu.ReplyMarkup.InlineKeyboard) != 3 {
		t.Fatalf("menu rows = %d", len(menu.ReplyMarkup.InlineKeyboard))
	}
	if !strings.Contains(menu.Text, "Root Bot") || strings.Contains(menu.Text, "Привет") {
		t.Fatalf("greeting = %q, want English", menu.Text)
	}

	// Press "Create a bot": the root bot handles the callback in-process and
	// asks for the username straight away (the display name is set by the bot
	// itself once it has a token).
	callbackMsg := menu
	if _, err := s.CreateBotCallback(ctx, owner.ID, chat.ID, callbackMsg.ID, rootCallbackNewBot); err != nil {
		t.Fatal(err)
	}
	state, ok := s.repos.Bots.GetBotFatherState(ctx, owner.ID)
	if !ok || state.Step != "newbot_username" {
		t.Fatalf("state = %+v ok=%v", state, ok)
	}
	if updates, err := s.repos.Bots.GetBotUpdates(ctx, bot.UserID, 0, 10); err != nil {
		t.Fatal(err)
	} else if len(updates) != 0 {
		t.Fatalf("root callback was queued: %+v", updates)
	}

	// The inline Cancel button is context-aware too.
	prompt, _, _, err := s.repos.Messages.GetMessagesPaginatedE(ctx, chat.ID, 10, "")
	if err != nil {
		t.Fatal(err)
	}
	var cancelMessage *model.Message
	for i := range prompt {
		if prompt[i].ReplyMarkup != nil {
			cancelMessage = &prompt[i]
		}
	}
	if cancelMessage == nil {
		t.Fatal("cancel prompt missing")
	}
	if _, err := s.CreateBotCallback(ctx, owner.ID, chat.ID, cancelMessage.ID, rootCallbackCancel); err != nil {
		t.Fatal(err)
	}
	if _, ok := s.repos.Bots.GetBotFatherState(ctx, owner.ID); ok {
		t.Fatal("state survived the inline cancel")
	}
	if _, err := s.CreateBotCallback(ctx, owner.ID, chat.ID, cancelMessage.ID, rootCallbackCancel); err != nil {
		t.Fatal(err)
	}
	messages, _, _, err = s.repos.Messages.GetMessagesPaginatedE(ctx, chat.ID, 10, "")
	if err != nil {
		t.Fatal(err)
	}
	last := messages[len(messages)-1]
	if !strings.Contains(last.Text, "Nothing to cancel") {
		t.Fatalf("second inline cancel = %q", last.Text)
	}

	s.HandleRootBotCommand(ctx, chat, &model.Message{FromID: owner.ID, Text: "/cancel"})
	state, ok = s.repos.Bots.GetBotFatherState(ctx, owner.ID)
	if ok {
		t.Fatalf("state survived cancel: %+v", state)
	}
	// Outside a flow the command must not claim that something was cancelled.
	s.HandleRootBotCommand(ctx, chat, &model.Message{FromID: owner.ID, Text: "/cancel"})
	messages, _, _, err = s.repos.Messages.GetMessagesPaginatedE(ctx, chat.ID, 10, "")
	if err != nil {
		t.Fatal(err)
	}
	last = messages[len(messages)-1]
	if last.FromID != bot.UserID || !strings.Contains(last.Text, "Nothing to cancel") {
		t.Fatalf("last reply = %+v", last)
	}
}

// rootChatMessage loads the newest message of the root bot chat.
func rootChatMessage(t *testing.T, s *Service, chatID string) *model.Message {
	t.Helper()

	messages, _, _, err := s.repos.Messages.GetMessagesPaginatedE(context.Background(), chatID, 20, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) == 0 {
		t.Fatal("the chat has no messages")
	}

	return &messages[len(messages)-1]
}

// chatMessage loads one message of a chat by id.
func chatMessage(t *testing.T, s *Service, chatID, messageID string) *model.Message {
	t.Helper()

	msg, err := s.repos.Messages.GetMessage(context.Background(), chatID, messageID)
	if err != nil {
		t.Fatal(err)
	}

	return &msg
}

// buttonData returns the callback data of the button whose text starts with
// prefix.
func buttonData(t *testing.T, markup *model.InlineKeyboardMarkup, prefix string) string {
	t.Helper()

	for _, row := range markup.InlineKeyboard {
		for _, button := range row {
			if strings.HasPrefix(button.Text, prefix) {
				return button.CallbackData
			}
		}
	}
	t.Fatalf("no button with text prefix %q in %+v", prefix, markup)

	return ""
}

// /mybots answers with one button per bot, the card edits the list message in
// place, and the token/delete confirmations walk the whole management flow.
//
//nolint:gocyclo // one scenario walks the dialog the way a user does.
func TestRootBotBotsListCardAndManagementCallbacks(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, _ := newAdminUser(t, s, "alice")

	bot, _, err := s.EnsureMasterBot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	view, err := s.OpenBotChat(ctx, owner.ID, MasterBotUsername)
	if err != nil {
		t.Fatal(err)
	}
	chat, ok := s.repos.Chats.GetChat(ctx, view.ID)
	if !ok {
		t.Fatal("root chat missing")
	}

	created, err := s.CreateBot(ctx, owner.ID, "menu_bot", "Menu")
	if err != nil {
		t.Fatal(err)
	}

	s.HandleRootBotCommand(ctx, chat, &model.Message{FromID: owner.ID, Text: "/mybots"})
	list := rootChatMessage(t, s, chat.ID)
	if !strings.Contains(list.Text, "@menu_bot") {
		t.Fatalf("list text = %q", list.Text)
	}
	if list.ReplyMarkup == nil {
		t.Fatal("the list has no inline keyboard")
	}
	if data := buttonData(t, list.ReplyMarkup, "@menu_bot"); data != "bot:menu_bot" {
		t.Fatalf("bot button data = %q", data)
	}
	if !strings.Contains(list.ReplyMarkup.InlineKeyboard[0][0].Text, "· active") {
		t.Fatalf("bot button text = %q", list.ReplyMarkup.InlineKeyboard[0][0].Text)
	}

	messagesBefore, _, _, err := s.repos.Messages.GetMessagesPaginatedE(ctx, chat.ID, 50, "")
	if err != nil {
		t.Fatal(err)
	}

	// The card replaces the list message instead of appending a new one.
	if _, err := s.CreateBotCallback(ctx, owner.ID, chat.ID, list.ID, "bot:menu_bot"); err != nil {
		t.Fatal(err)
	}
	card := rootChatMessage(t, s, chat.ID)
	if card.ID != list.ID {
		t.Fatalf("the card was sent as a new message (%s != %s)", card.ID, list.ID)
	}
	if !strings.Contains(card.Text, "@menu_bot — active") || !strings.Contains(card.Text, "Menu") {
		t.Fatalf("card text = %q", card.Text)
	}
	if data := buttonData(t, card.ReplyMarkup, "New token"); data != "token_ask:menu_bot" {
		t.Fatalf("token button = %q", data)
	}
	if data := buttonData(t, card.ReplyMarkup, "Delete bot"); data != "delete_ask:menu_bot" {
		t.Fatalf("delete button = %q", data)
	}
	if data := buttonData(t, card.ReplyMarkup, "Back"); data != "mybots" {
		t.Fatalf("back button = %q", data)
	}

	// Token confirmation: no rotation before the second tap.
	if _, err := s.CreateBotCallback(ctx, owner.ID, chat.ID, card.ID, "token_ask:menu_bot"); err != nil {
		t.Fatal(err)
	}
	ask := rootChatMessage(t, s, chat.ID)
	if !strings.Contains(ask.Text, "Revoke the current token and issue a new one?") {
		t.Fatalf("token ask = %q", ask.Text)
	}
	if data := buttonData(t, ask.ReplyMarkup, "Revoke"); data != "token_confirm:menu_bot" {
		t.Fatalf("confirm button = %q", data)
	}

	if _, err := s.CreateBotCallback(ctx, owner.ID, chat.ID, ask.ID, "token_confirm:menu_bot"); err != nil {
		t.Fatal(err)
	}
	secret := rootChatMessage(t, s, chat.ID)
	if !strings.Contains(secret.Text, "New token for @menu_bot") ||
		!strings.Contains(secret.Text, "previous token has been revoked") {

		t.Fatalf("token message = %q", secret.Text)
	}
	token := secret.Text[strings.LastIndex(secret.Text, "\n")+1:]
	if !strings.HasPrefix(token, "fcb_") {
		t.Fatalf("token = %q", token)
	}
	if _, _, ok := s.GetBotByToken(ctx, created.Token); ok {
		t.Fatal("the previous token still resolves")
	}
	if _, _, ok := s.GetBotByToken(ctx, token); !ok {
		t.Fatal("the new token does not resolve")
	}

	// Deleting from the card asks first, keeps the chat, then retires the bot.
	// The card message is edited in place, so it is read by id, not as the
	// newest message of the chat.
	if _, err := s.CreateBotCallback(ctx, owner.ID, chat.ID, card.ID, "delete_ask:menu_bot"); err != nil {
		t.Fatal(err)
	}
	ask = chatMessage(t, s, chat.ID, card.ID)
	if !strings.Contains(ask.Text, "Delete @menu_bot? Chats and message history stay.") {
		t.Fatalf("delete ask = %q", ask.Text)
	}
	if _, err := s.CreateBotCallback(ctx, owner.ID, chat.ID, ask.ID, "delete_confirm:menu_bot"); err != nil {
		t.Fatal(err)
	}
	done := chatMessage(t, s, chat.ID, card.ID)
	if !strings.Contains(done.Text, "Bot @menu_bot deleted. Its chats and history are kept.") {
		t.Fatalf("delete reply = %q", done.Text)
	}
	if _, ok := s.repos.Bots.GetBot(ctx, created.User.ID); ok {
		t.Fatal("the bot still resolves after delete_confirm")
	}

	after, _, _, err := s.repos.Messages.GetMessagesPaginatedE(ctx, chat.ID, 50, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(after) > len(messagesBefore)+3 {
		t.Fatalf("the dialog grew by %d messages, want edits instead", len(after)-len(messagesBefore))
	}

	// The bot itself is untouched: the root bot cannot be removed.
	if _, ok := s.repos.Bots.GetBot(ctx, bot.UserID); !ok {
		t.Fatal("the root bot disappeared")
	}
}

// The owner-facing enable/disable commands are gone: a bot is only switched
// off by an administrator (or by deleting it).
func TestRootBotOwnerCannotDisableBots(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, _ := newAdminUser(t, s, "alice")

	if _, _, err := s.EnsureMasterBot(ctx); err != nil {
		t.Fatal(err)
	}
	view, err := s.OpenBotChat(ctx, owner.ID, MasterBotUsername)
	if err != nil {
		t.Fatal(err)
	}
	chat, ok := s.repos.Chats.GetChat(ctx, view.ID)
	if !ok {
		t.Fatal("root chat missing")
	}

	created, err := s.CreateBot(ctx, owner.ID, "stay_bot", "")
	if err != nil {
		t.Fatal(err)
	}

	for _, command := range []string{"/revoke stay_bot", "/disable stay_bot", "/enable stay_bot"} {
		s.HandleRootBotCommand(ctx, chat, &model.Message{FromID: owner.ID, Text: command})
		reply := rootChatMessage(t, s, chat.ID)
		if !strings.Contains(reply.Text, "Unknown command") {
			t.Fatalf("%s reply = %q", command, reply.Text)
		}
	}

	bot, ok := s.repos.Bots.GetBot(ctx, created.User.ID)
	if !ok || !bot.IsActive {
		t.Fatalf("bot state = %+v ok=%v", bot, ok)
	}

	// /delete is the supported way out.
	s.HandleRootBotCommand(ctx, chat, &model.Message{FromID: owner.ID, Text: "/delete stay_bot"})
	reply := rootChatMessage(t, s, chat.ID)
	if !strings.Contains(reply.Text, "Bot @stay_bot deleted") {
		t.Fatalf("delete reply = %q", reply.Text)
	}
	if _, ok := s.repos.Bots.GetBot(ctx, created.User.ID); ok {
		t.Fatal("the bot is still listed")
	}
}

// A button press whose message was already deleted must fall back to a new
// reply: rootShow cannot edit a missing row and must not panic or stay silent.
func TestRootBotFallsBackToANewMessageWhenTheCardIsGone(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, _ := newAdminUser(t, s, "alice")

	if _, _, err := s.EnsureMasterBot(ctx); err != nil {
		t.Fatal(err)
	}
	view, err := s.OpenBotChat(ctx, owner.ID, MasterBotUsername)
	if err != nil {
		t.Fatal(err)
	}
	chat, ok := s.repos.Chats.GetChat(ctx, view.ID)
	if !ok {
		t.Fatal("root chat missing")
	}

	s.HandleRootBotCommand(ctx, chat, &model.Message{FromID: owner.ID, Text: "/mybots"})
	list := rootChatMessage(t, s, chat.ID)
	before, _, _, err := s.repos.Messages.GetMessagesPaginatedE(ctx, chat.ID, 50, "")
	if err != nil {
		t.Fatal(err)
	}

	if err := s.repos.Messages.DeleteRawMessage(ctx, chat.ID, list.ID); err != nil {
		t.Fatal(err)
	}

	if err := s.HandleRootBotCallback(ctx, chat.ID, owner.ID, list.ID, rootCallbackBotsList); err != nil {
		t.Fatal(err)
	}

	after, _, _, err := s.repos.Messages.GetMessagesPaginatedE(ctx, chat.ID, 50, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(after) != len(before) {
		t.Fatalf("messages = %d, want the deleted card replaced in place (%d)", len(after), len(before))
	}
	reply := rootChatMessage(t, s, chat.ID)
	if !strings.Contains(reply.Text, "no bots yet") {
		t.Fatalf("fallback reply = %q", reply.Text)
	}
}

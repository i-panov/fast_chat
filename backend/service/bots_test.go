package service

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"fast_chat/model"
)

func v3TestPayload() string {
	nonce := base64.RawURLEncoding.EncodeToString(make([]byte, 24))
	box := base64.RawURLEncoding.EncodeToString(make([]byte, 48))
	sender := base64.RawURLEncoding.EncodeToString(make([]byte, 32))
	identity := base64.RawURLEncoding.EncodeToString(make([]byte, 32))
	signature := base64.RawURLEncoding.EncodeToString(make([]byte, 64))
	return fmt.Sprintf(
		`{"v":3,"nonce":%q,"senderKey":%q,"identityKey":%q,"identitySig":%q,"envelopes":[{"keyId":"u1","keyVersion":1,"box":%q,"nonce":%q}]}`,
		nonce, sender, identity, signature, box, nonce,
	)
}

func TestBotChatRoundTrip(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	created, err := s.CreateBot(ctx, owner.ID, "weather_bot", "Погода")
	if err != nil {
		t.Fatal(err)
	}
	if created.Token == "" || created.User.IsBot != true {
		t.Fatalf("created bot = %+v", created)
	}
	if _, _, ok := s.GetBotByToken(ctx, created.Token); !ok {
		t.Fatal("token does not resolve")
	}

	view, err := s.OpenBotChat(ctx, owner.ID, "weather_bot")
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Members) != 2 || view.BotID == "" {
		t.Fatalf("bot chat = %+v", view)
	}

	msg, err := s.SendMessage(ctx, &model.Chat{ID: view.ID, Type: "private", Members: []string{owner.ID, created.User.ID}, BotID: created.User.ID}, "", owner.ID, "alice", &SendMessageInput{Text: "hello"})
	if err != nil {
		t.Fatal(err)
	}
	if msg.Text != "hello" {
		t.Fatalf("message = %+v", msg)
	}

	updates, err := s.PollBotUpdates(ctx, created.User.ID, 0, 100, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(updates) != 1 || updates[0].Type != "message" {
		t.Fatalf("updates = %+v", updates)
	}

	reply, err := s.SendBotMessage(ctx, created.User.ID, view.ID, "hello from bot", nil)
	if err != nil {
		t.Fatal(err)
	}
	if reply.Text != "hello from bot" || reply.FromID != created.User.ID {
		t.Fatalf("reply = %+v", reply)
	}
}

func TestBotMessageIntoChannel(t *testing.T) {
	svc, ownerID, chatID := channelFixture(t, ChannelModeServer)
	ctx := context.Background()

	created, err := svc.CreateBot(ctx, ownerID, "channel_bot", "Channel Bot")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.AddChatMember(ctx, chatID, created.User.ID); err != nil {
		t.Fatalf("add bot to channel: %v", err)
	}

	msg, err := svc.SendBotMessage(ctx, created.User.ID, chatID, "hello channel", nil)
	if err != nil {
		t.Fatal(err)
	}
	if msg.Text != "hello channel" || msg.FromID != created.User.ID {
		t.Fatalf("channel bot message = %+v", msg)
	}
}

func TestRootBotCreatesBot(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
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
	send := func(text string) {
		t.Helper()
		if _, err := s.SendMessage(ctx, chat, "", owner.ID, "alice", &SendMessageInput{Text: text}); err != nil {
			t.Fatal(err)
		}
	}
	send("/newbot")
	send("weather_bot")

	bots, err := s.repos.Bots.ListBotsByOwner(ctx, owner.ID)
	if err != nil || len(bots) != 1 {
		t.Fatalf("bots = %+v err=%v", bots, err)
	}

	// The display name is not asked for anymore: the bot starts with its
	// username and renames itself through setDisplayName.
	created, ok := s.repos.Users.GetUserByID(ctx, bots[0].UserID)
	if !ok || created.DisplayName != "weather_bot" {
		t.Fatalf("created user = %+v", created)
	}

	messages, _, _, err := s.repos.Messages.GetMessagesPaginatedE(ctx, chat.ID, 10, "")
	if err != nil {
		t.Fatal(err)
	}
	last := messages[len(messages)-1]
	if !strings.Contains(last.Text, "Bot created: @weather_bot") ||
		!strings.Contains(last.Text, "setDisplayName") {

		t.Fatalf("creation message = %q", last.Text)
	}
}

func TestBotInlineCallback(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	created, err := s.CreateBot(ctx, owner.ID, "weather_bot", "Погода")
	if err != nil {
		t.Fatal(err)
	}
	view, err := s.OpenBotChat(ctx, owner.ID, "weather_bot")
	if err != nil {
		t.Fatal(err)
	}
	markup := &model.InlineKeyboardMarkup{InlineKeyboard: [][]model.InlineKeyboardButton{{
		{Text: "Да", CallbackData: "yes"},
	}}}
	msg, err := s.SendBotMessage(ctx, created.User.ID, view.ID, "Выбери", markup)
	if err != nil {
		t.Fatal(err)
	}
	if msg.ReplyMarkup == nil {
		t.Fatal("markup not stored")
	}
	q, err := s.CreateBotCallback(ctx, owner.ID, view.ID, msg.ID, "yes")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.AnswerBotCallback(ctx, created.User.ID, q.ID, "ok", false, false, ""); err != nil {
		t.Fatal(err)
	}
}

func TestBotEditAndDeleteOwnMessage(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	created, err := s.CreateBot(ctx, owner.ID, "edit_bot", "Edit")
	if err != nil {
		t.Fatal(err)
	}
	view, err := s.OpenBotChat(ctx, owner.ID, "edit_bot")
	if err != nil {
		t.Fatal(err)
	}
	markup := &model.InlineKeyboardMarkup{InlineKeyboard: [][]model.InlineKeyboardButton{{
		{Text: "Approve", CallbackData: "ea:once:1"},
	}}}
	msg, err := s.SendBotMessage(ctx, created.User.ID, view.ID, "before", markup)
	if err != nil {
		t.Fatal(err)
	}
	if msg.ReplyMarkup == nil {
		t.Fatal("markup not stored")
	}
	updated, err := s.EditBotMessage(ctx, created.User.ID, view.ID, msg.ID, "after", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}
	if updated.Text != "after" {
		t.Fatalf("edited text = %q", updated.Text)
	}
	if updated.ReplyMarkup != nil {
		t.Fatal("edit without reply_markup must clear the keyboard")
	}
	stored, err := s.repos.Messages.GetMessage(ctx, view.ID, msg.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.ReplyMarkup != nil {
		t.Fatal("cleared keyboard still stored")
	}
	if err := s.DeleteBotMessage(ctx, created.User.ID, view.ID, msg.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.repos.Messages.GetMessage(ctx, view.ID, msg.ID); err == nil {
		t.Fatal("deleted message still exists")
	}
}

func TestCreatePrivateChatRoutesToBot(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	created, err := s.CreateBot(ctx, owner.ID, "route_bot", "Route")
	if err != nil {
		t.Fatal(err)
	}
	view, err := s.CreatePrivateChat(ctx, owner.ID, created.User.ID, true)
	if err != nil {
		t.Fatal(err)
	}
	if !view.IsBotChat || view.BotID != created.User.ID {
		t.Fatalf("view = %+v", view)
	}
}

func TestCreatePrivateChatIgnoresBotFlagForHuman(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	bob, err := s.repos.Users.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	view, err := s.CreatePrivateChat(ctx, alice.ID, bob.ID, true)
	if err != nil {
		t.Fatal(err)
	}
	if view.IsBotChat || view.BotID != "" || view.BotEncryptionMode != "" {
		t.Fatalf("human chat was marked as a bot chat: %+v", view)
	}

	chat, ok := s.repos.Chats.GetChat(ctx, view.ID)
	if !ok {
		t.Fatal("chat missing")
	}
	if chat.BotID != "" || chat.BotEncryptionMode != "" {
		t.Fatalf("stored chat was poisoned: botID=%q mode=%q", chat.BotID, chat.BotEncryptionMode)
	}
}

func TestBotEncryptionMode(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	created, err := s.CreateBot(ctx, owner.ID, "crypto_bot", "Crypto")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetBotEncryptionKey(ctx, created.User.ID, "cHVibGlj", "aWRlbnRpdHk="); err != nil {
		t.Fatal(err)
	}
	bot, ok := s.repos.Bots.GetBot(ctx, created.User.ID)
	if !ok || bot.EncryptionMode != "e2ee" {
		t.Fatalf("bot = %+v", bot)
	}
	view, err := s.OpenBotChat(ctx, owner.ID, "crypto_bot")
	if err != nil {
		t.Fatal(err)
	}
	if view.BotEncryptionMode != "e2ee" {
		t.Fatalf("mode = %q", view.BotEncryptionMode)
	}
	payload := v3TestPayload()
	msg, err := s.SendBotEncryptedMessageWithID(ctx, created.User.ID, view.ID, "test-encrypted-id", "ciphertext", payload)
	if err != nil {
		t.Fatal(err)
	}
	if !msg.Encrypted || msg.Text != "ciphertext" {
		t.Fatalf("msg = %+v", msg)
	}
}

func TestBotUpdateCarriesEncryptionAndAuthor(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	created, err := s.CreateBot(ctx, owner.ID, "update_bot", "Update")
	if err != nil {
		t.Fatal(err)
	}
	view, err := s.OpenBotChat(ctx, owner.ID, "update_bot")
	if err != nil {
		t.Fatal(err)
	}
	msg := &model.Message{
		ID: "m1", ChatID: view.ID, FromID: owner.ID, FromNick: "Alice",
		Text: "cipher", Encrypted: true, EncryptedPayload: `{"v":1}`,
		CreatedAt: time.Now().UTC(),
	}
	s.AppendBotMessageUpdate(ctx, view.ID, msg)
	updates, err := s.PollBotUpdates(ctx, created.User.ID, 0, 10, 0)
	if err != nil || len(updates) != 1 {
		t.Fatalf("updates = %v err=%v", updates, err)
	}
	if !strings.Contains(updates[0].Payload, `"encrypted_payload":"{\"v\":1}"`) {
		t.Fatalf("payload = %s", updates[0].Payload)
	}
	if !strings.Contains(updates[0].Payload, `"username":"alice"`) ||
		!strings.Contains(updates[0].Payload, `"is_bot":false`) {

		t.Fatalf("from payload = %s", updates[0].Payload)
	}
}

func TestBotSendsFileAndLocation(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	created, err := s.CreateBot(ctx, owner.ID, "media_bot", "Media")
	if err != nil {
		t.Fatal(err)
	}
	view, err := s.OpenBotChat(ctx, owner.ID, "media_bot")
	if err != nil {
		t.Fatal(err)
	}
	file, err := s.repos.Files.SaveFile(ctx, "hash", "text/plain", 5, "a.txt", "a.txt", created.User.ID)
	if err != nil {
		t.Fatal(err)
	}
	withFile, err := s.SendBotFile(ctx, created.User.ID, view.ID, file.ID, "caption")
	if err != nil {
		t.Fatal(err)
	}
	if len(withFile.Files) != 1 || withFile.Files[0].OriginalName != "a.txt" {
		t.Fatalf("files = %+v", withFile.Files)
	}
	withLocation, err := s.SendBotLocation(ctx, created.User.ID, view.ID, 55.75, 37.61)
	if err != nil {
		t.Fatal(err)
	}
	if withLocation.Location == nil || withLocation.Location.Lat != 55.75 {
		t.Fatalf("location = %+v", withLocation.Location)
	}
}

func TestBotE2EEFileEnforcement(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "files@test.local", "files", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	created, err := s.CreateBot(ctx, owner.ID, "files_bot", "Files")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetBotEncryptionKey(ctx, created.User.ID, "cHVibGlj", "aWRlbnRpdHk="); err != nil {
		t.Fatal(err)
	}
	view, err := s.OpenBotChat(ctx, owner.ID, "files_bot")
	if err != nil {
		t.Fatal(err)
	}
	plaintext, err := s.repos.Files.SaveFileEncrypted(ctx, "plain-hash", "text/plain", 4, "a.txt", "a.txt", created.User.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	encrypted, err := s.repos.Files.SaveFileEncrypted(ctx, "enc-hash", "text/plain", 4, "b.txt", "b.txt", created.User.ID, true)
	if err != nil {
		t.Fatal(err)
	}
	payload := v3TestPayload()
	if _, err := s.SendBotMessageWithFiles(ctx, created.User.ID, view.ID, "x", nil, []string{plaintext.ID}, true, payload, nil); err == nil {
		t.Fatal("plaintext file accepted in e2ee bot chat")
	}
	if _, err := s.SendBotMessageWithFiles(ctx, created.User.ID, view.ID, "x", nil, []string{encrypted.ID}, true, payload, nil); err != nil {
		t.Fatalf("encrypted file rejected: %v", err)
	}
}

// fakeFileFederation answers every signed request with the canned bytes of a
// remote file and records the URL, so the test sees which endpoint the
// placeholder is fetched from.
type fakeFileFederation struct {
	body     []byte
	requests []string
}

func (f *fakeFileFederation) URL(remoteServer, path string) string {
	return "https://" + remoteServer + path
}

func (f *fakeFileFederation) Request(_ context.Context, _, urlStr string, _ any) ([]byte, error) {
	f.requests = append(f.requests, urlStr)

	return f.body, nil
}

func TestFetchFederatedBotFile(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	remote := &model.File{
		ID:           "remote-file-1",
		Hash:         "remote-hash",
		MimeType:     "image/png",
		Size:         4,
		OriginalName: "photo.png",
		UploadedBy:   "bob:remote.test",
		RemoteServer: "remote.test",
	}
	if err := s.repos.Files.CreateRemoteFile(ctx, remote); err != nil {
		t.Fatal(err)
	}

	fed := &fakeFileFederation{body: []byte("data")}
	s.SetFederationClient(fed)

	body, file, err := s.FetchFederatedFile(ctx, remote.ID)
	if err != nil {
		t.Fatal(err)
	}
	if string(body) != "data" || file.ID != remote.ID || file.RemoteServer != "remote.test" {
		t.Fatalf("body=%q file=%+v", body, file)
	}
	if len(fed.requests) != 1 || fed.requests[0] != "https://remote.test/api/federated/files/"+remote.ID {
		t.Fatalf("federation requests = %v", fed.requests)
	}

	// A local file is not fetched from a peer: its bytes are on this server.
	local, err := s.repos.Files.SaveFile(ctx, "local-hash", "text/plain", 5, "a.txt", "a.txt", "alice:localhost:8080")
	if err != nil {
		t.Fatal(err)
	}
	body, file, err = s.FetchFederatedFile(ctx, local.ID)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil || file.ID != local.ID || file.RemoteServer != "" {
		t.Fatalf("local body=%q file=%+v", body, file)
	}
	if len(fed.requests) != 1 {
		t.Fatalf("a local file must not call the peer: %v", fed.requests)
	}

	// Without a federated client the placeholder cannot be resolved.
	s.SetFederationClient(nil)
	if _, _, err := s.FetchFederatedFile(ctx, remote.ID); !errors.Is(err, ErrFileNotFound) {
		t.Fatalf("err = %v, want ErrFileNotFound", err)
	}
}

// A megabyte display name would be copied into every chat list the bot
// appears in; the bot endpoint applies the human limit.
func TestCreateBotRejectsOverlongDisplayName(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	owner, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	_, err = s.CreateBot(ctx, owner.ID, "long_bot", strings.Repeat("n", MaxDisplayNameRunes+1))
	if !errors.Is(err, ErrBotDisplayNameInvalid) {
		t.Fatalf("error = %v, want ErrBotDisplayNameInvalid", err)
	}
}

// The token of a disabled bot is exactly what needs rotating: a leaked token
// must be revocable without re-enabling the bot first.
func TestRotateBotTokenWorksForADisabledBot(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	owner, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	created, err := s.CreateBot(ctx, owner.ID, "rotate_bot", "Rotate")
	if err != nil {
		t.Fatal(err)
	}

	if err := s.repos.Bots.SetBotActive(ctx, created.User.ID, false, nil); err != nil {
		t.Fatal(err)
	}

	token, err := s.RotateBotToken(ctx, owner.ID, "rotate_bot")
	if err != nil {
		t.Fatalf("rotate of a disabled bot: %v", err)
	}

	if token == created.Token {
		t.Fatal("the token was not rotated")
	}

	// The old token stops resolving even though the bot is disabled.
	if _, _, ok := s.GetBotByToken(ctx, created.Token); ok {
		t.Fatal("the old token still resolves")
	}
}

// A bot blocked by the user must not keep sending chat actions or callback
// answers: both reach the user over the hub.
func TestBotBlockedByUserStopsChatActionsAndCallbackAnswers(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	owner, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	created, err := s.CreateBot(ctx, owner.ID, "quiet_bot", "Quiet")
	if err != nil {
		t.Fatal(err)
	}

	view, err := s.OpenBotChat(ctx, owner.ID, "quiet_bot")
	if err != nil {
		t.Fatal(err)
	}

	msg, err := s.SendBotMessage(ctx, created.User.ID, view.ID, "press", nil)
	if err != nil {
		t.Fatal(err)
	}

	query := &model.BotCallbackQuery{
		ID: "cb-1", BotID: created.User.ID, ChatID: view.ID,
		MessageID: msg.ID, UserID: owner.ID, Data: "yes", CreatedAt: time.Now().UTC(),
	}
	if err := s.repos.Bots.CreateBotCallbackQuery(ctx, query); err != nil {
		t.Fatal(err)
	}

	if err := s.BlockUser(ctx, owner.ID, created.User.ID); err != nil {
		t.Fatal(err)
	}

	if err := s.BotChatAction(ctx, created.User.ID, view.ID, "typing"); !errors.Is(err, ErrUserBlocked) {
		t.Errorf("BotChatAction = %v, want ErrUserBlocked", err)
	}

	if err := s.AnswerBotCallback(ctx, created.User.ID, "cb-1", "hi", false, false, ""); !errors.Is(err, ErrUserBlocked) {
		t.Errorf("AnswerBotCallback = %v, want ErrUserBlocked", err)
	}
}

func TestAnswerBotCallbackRejectsOverlongText(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	owner, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	created, err := s.CreateBot(ctx, owner.ID, "answer_bot", "Answer")
	if err != nil {
		t.Fatal(err)
	}

	view, err := s.OpenBotChat(ctx, owner.ID, "answer_bot")
	if err != nil {
		t.Fatal(err)
	}

	msg, err := s.SendBotMessage(ctx, created.User.ID, view.ID, "press", nil)
	if err != nil {
		t.Fatal(err)
	}

	if err := s.repos.Bots.CreateBotCallbackQuery(ctx, &model.BotCallbackQuery{
		ID: "cb-1", BotID: created.User.ID, ChatID: view.ID,
		MessageID: msg.ID, UserID: owner.ID, Data: "yes", CreatedAt: time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}

	err = s.AnswerBotCallback(ctx, created.User.ID, "cb-1", strings.Repeat("x", maxBotCallbackAnswerRunes+1), false, false, "")
	if !errors.Is(err, ErrBotAnswerTooLong) {
		t.Fatalf("error = %v, want ErrBotAnswerTooLong", err)
	}
}

// messageEventFields reads the id and text of a message carried by an SSE
// event. The service sends the row as a value in some paths and as a pointer
// in others.
func messageEventFields(data any) (string, string) {
	switch msg := data.(type) {
	case *model.Message:
		if msg == nil {
			return "", ""
		}

		return msg.ID, msg.Text
	case model.Message:
		return msg.ID, msg.Text
	default:
		return "", ""
	}
}

// A one-time token must not stay in the chat history: the bot profile keeps
// only its hash, and the chat keeps an editable placeholder instead of the
// token. The check is by message id and by the event actually emitted, so it
// cannot pass on a freshly appended message.
func TestRootBotSecretMessageExpires(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	recorder := &eventRecorder{}
	s.events = recorder

	// The expiry runs in a goroutine. A ":memory:" database gives every pool
	// connection its own schema, so the test pins the pool to one connection
	// before anything else touches it.
	sqlDB, err := s.testDB().DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)

	owner, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	created, err := s.CreateBot(ctx, owner.ID, "secret_bot", "Secret")
	if err != nil {
		t.Fatal(err)
	}

	view, err := s.OpenBotChat(ctx, owner.ID, "secret_bot")
	if err != nil {
		t.Fatal(err)
	}

	previous := oneTimeTokenTTL
	oneTimeTokenTTL = 20 * time.Millisecond

	t.Cleanup(func() { oneTimeTokenTTL = previous })

	s.rootReplySecret(ctx, created.User.ID, view.ID, "Token (shown once): abc")

	// The message is known by id from the message event that created it, not
	// by "the newest message in the chat": the rewrite must not spawn a new
	// row.
	var messageID string
	for _, event := range recorder.all() {
		if event.Event.Event != eventNewMessage {
			continue
		}
		if id, text := messageEventFields(event.Event.Data); strings.Contains(text, "abc") {
			messageID = id
		}
	}
	if messageID == "" {
		t.Fatal("the token message was never announced")
	}

	deadline := time.Now().Add(2 * time.Second)
	for !secretRewritten(ctx, t, s, view.ID, messageID, recorder) {
		if time.Now().After(deadline) {
			t.Fatalf("the token message was not rewritten and announced (id %s)", messageID)
		}

		time.Sleep(10 * time.Millisecond)
	}
}

// secretRewritten reports whether the token row was replaced by the
// placeholder, edited in place, and announced as message_updated. The row is
// updated before the event is sent, so a caller must poll: the first pass may
// already see the new text without the event.
func secretRewritten(
	ctx context.Context,
	t *testing.T,
	s *Service,
	chatID, messageID string,
	recorder *eventRecorder,
) bool {

	t.Helper()

	stored, err := s.repos.Messages.GetMessage(ctx, chatID, messageID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Text != rootTokenExpiredText {
		return false
	}
	if stored.ReplyMarkup == nil {
		t.Fatal("the placeholder has no menu")
	}

	messages, _, _, err := s.repos.Messages.GetMessagesPaginatedE(ctx, chatID, 10, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) != 1 {
		t.Fatalf("chat has %d messages, want the token message edited in place", len(messages))
	}

	// The rewrite is a normal edit: clients get message_updated for that id,
	// not a message_deleted for a message that still exists.
	updated := false
	for _, event := range recorder.all() {
		switch event.Event.Event {
		case eventMessageDeleted:
			t.Fatalf("the token message was deleted: %+v", event)
		case eventMessageUpdated:
			if id, text := messageEventFields(event.Event.Data); id == messageID && text == rootTokenExpiredText {
				updated = true
			}
		}
	}

	return updated
}

// A chat whose bot was deleted keeps its history but must not accept new
// messages or button presses: both would write into a queue nobody polls.
func TestDeletedBotChatRejectsMessagesAndCallbacks(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	owner, _ := newAdminUser(t, s, "alice")
	created, err := s.CreateBot(ctx, owner.ID, "gone_chat_bot", "Gone")
	if err != nil {
		t.Fatal(err)
	}
	view, err := s.OpenBotChat(ctx, owner.ID, "gone_chat_bot")
	if err != nil {
		t.Fatal(err)
	}
	chat, ok := s.repos.Chats.GetChat(ctx, view.ID)
	if !ok {
		t.Fatal("chat missing")
	}

	markup := &model.InlineKeyboardMarkup{InlineKeyboard: [][]model.InlineKeyboardButton{
		{{Text: "Yes", CallbackData: "yes"}},
	}}
	msg, err := s.SendBotMessage(ctx, created.User.ID, view.ID, "press", markup)
	if err != nil {
		t.Fatal(err)
	}

	// While the bot is alive, the message and the button work.
	if _, err := s.SendMessage(ctx, chat, "", owner.ID, "alice", &SendMessageInput{Text: "hello"}); err != nil {
		t.Fatalf("a live bot chat rejected a message: %v", err)
	}
	if _, err := s.CreateBotCallback(ctx, owner.ID, view.ID, msg.ID, "yes"); err != nil {
		t.Fatalf("a live bot rejected a callback: %v", err)
	}

	if err := s.DeleteOwnedBot(ctx, owner.ID, "gone_chat_bot"); err != nil {
		t.Fatal(err)
	}

	if _, err := s.SendMessage(ctx, chat, "", owner.ID, "alice", &SendMessageInput{Text: "hello again"}); !errors.Is(err, ErrBotNotActive) {
		t.Fatalf("message to a deleted bot err = %v, want ErrBotNotActive", err)
	}
	if _, err := s.CreateBotCallback(ctx, owner.ID, view.ID, msg.ID, "yes"); !errors.Is(err, ErrBotNotActive) {
		t.Fatalf("callback on a deleted bot err = %v, want ErrBotNotActive", err)
	}

	// An admin-disabled bot (row present, IsActive=false) stays writable: its
	// queue is consumed again after re-enabling.
	disabled, err := s.CreateBot(ctx, owner.ID, "paused_bot", "Paused")
	if err != nil {
		t.Fatal(err)
	}
	paused, err := s.OpenBotChat(ctx, owner.ID, "paused_bot")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Bots.SetBotActive(ctx, disabled.User.ID, false, nil); err != nil {
		t.Fatal(err)
	}
	pausedChat, ok := s.repos.Chats.GetChat(ctx, paused.ID)
	if !ok {
		t.Fatal("paused chat missing")
	}
	if _, err := s.SendMessage(ctx, pausedChat, "", owner.ID, "alice", &SendMessageInput{Text: "queued"}); err != nil {
		t.Fatalf("a disabled (not deleted) bot rejected a message: %v", err)
	}
}

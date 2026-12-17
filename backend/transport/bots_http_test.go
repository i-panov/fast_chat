package transport

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"fast_chat/model"
	"fast_chat/ratelimit"
)

// A bot the user blocked must get 403, not 500: the SDK treats 500 as
// retryable and hammers the endpoint.
func TestBotApiBlockedUserIsForbidden(t *testing.T) {
	ts := newDomainTestServer(t)
	ctx := context.Background()

	owner := createTestUser(t, ts.Store)
	created, err := ts.Svc.CreateBot(ctx, owner.ID, "blocked_bot", "Blocked")
	if err != nil {
		t.Fatal(err)
	}

	view, err := ts.Svc.OpenBotChat(ctx, owner.ID, "blocked_bot")
	if err != nil {
		t.Fatal(err)
	}

	if err := ts.Svc.BlockUser(ctx, owner.ID, created.User.ID); err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/bot-api/sendMessage", created.Token,
		`{"chat_id":"`+view.ID+`","text":"hello"}`))

	if rec.Code != http.StatusForbidden {
		t.Fatalf("sendMessage = %d, want 403: %s", rec.Code, rec.Body.String())
	}
}

// A retried answerCallbackQuery is a normal conflict, not a server error: the
// query already has an answer.
func TestBotApiDuplicateCallbackAnswerIsConflict(t *testing.T) {
	ts := newDomainTestServer(t)
	ctx := context.Background()

	owner := createTestUser(t, ts.Store)
	created, err := ts.Svc.CreateBot(ctx, owner.ID, "callback_bot", "Callback")
	if err != nil {
		t.Fatal(err)
	}

	view, err := ts.Svc.OpenBotChat(ctx, owner.ID, "callback_bot")
	if err != nil {
		t.Fatal(err)
	}

	msg, err := ts.Svc.SendBotMessage(ctx, created.User.ID, view.ID, "press a button", nil)
	if err != nil {
		t.Fatal(err)
	}

	query := &model.BotCallbackQuery{
		ID: "cb-1", BotID: created.User.ID, ChatID: view.ID,
		MessageID: msg.ID, UserID: owner.ID, Data: "yes", CreatedAt: time.Now().UTC(),
	}
	if err := ts.Store.CreateBotCallbackQuery(ctx, query); err != nil {
		t.Fatal(err)
	}

	body := `{"callback_query_id":"cb-1","text":"ok","show_alert":false}`

	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/bot-api/answerCallbackQuery", created.Token, body))
	if rec.Code != http.StatusOK {
		t.Fatalf("first answer = %d, want 200: %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/bot-api/answerCallbackQuery", created.Token, body))
	if rec.Code != http.StatusConflict {
		t.Fatalf("second answer = %d, want 409: %s", rec.Code, rec.Body.String())
	}
}

// A bot file must be served with the same hardening as a user file: no inline
// HTML in the site origin.
func TestBotDownloadFileHardensTheResponse(t *testing.T) {
	ts := newDomainTestServer(t)
	ctx := context.Background()

	owner := createTestUser(t, ts.Store)
	created, err := ts.Svc.CreateBot(ctx, owner.ID, "file_bot", "Files")
	if err != nil {
		t.Fatal(err)
	}

	view, err := ts.Svc.OpenBotChat(ctx, owner.ID, "file_bot")
	if err != nil {
		t.Fatal(err)
	}

	const storagePath = "bot-file.html"
	if err := os.WriteFile(filepath.Join(ts.Cfg.Uploads.Dir, storagePath), []byte("<html></html>"), 0o600); err != nil {
		t.Fatal(err)
	}

	file, err := ts.Store.SaveFile(ctx, "hash-bot-file", "text/html", 13, "page.html", storagePath, created.User.ID)
	if err != nil {
		t.Fatal(err)
	}

	if _, err := ts.Svc.SendBotFile(ctx, created.User.ID, view.ID, file.ID, "here"); err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/bot-api/files/"+file.ID, created.Token, ""))

	if rec.Code != http.StatusOK {
		t.Fatalf("download = %d: %s", rec.Code, rec.Body.String())
	}

	if got := rec.Header().Get("Content-Security-Policy"); got != "default-src 'none'; sandbox" {
		t.Errorf("Content-Security-Policy = %q", got)
	}

	if got := rec.Header().Get("Content-Disposition"); len(got) < len("attachment") || got[:len("attachment")] != "attachment" {
		t.Errorf("Content-Disposition = %q, want an attachment", got)
	}

	if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Errorf("X-Content-Type-Options = %q", got)
	}
}

// Corrupted StoragePath escaping the uploads directory must be refused by the
// bot download endpoint too, before any bytes or headers are sent.
func TestBotDownloadFileRejectsTraversal(t *testing.T) {
	ts := newDomainTestServer(t)
	ctx := context.Background()

	owner := createTestUser(t, ts.Store)
	created, err := ts.Svc.CreateBot(ctx, owner.ID, "traversal_bot", "Traversal")
	if err != nil {
		t.Fatal(err)
	}
	view, err := ts.Svc.OpenBotChat(ctx, owner.ID, "traversal_bot")
	if err != nil {
		t.Fatal(err)
	}
	sentinel := "bot-traversal-sentinel"
	if err := os.WriteFile(filepath.Join(filepath.Dir(ts.Cfg.Uploads.Dir), "bot-sentinel.txt"), []byte(sentinel), 0o600); err != nil {
		t.Fatal(err)
	}
	evil, err := ts.Store.SaveFile(ctx, "evil-hash-bot", "text/plain; charset=utf-8", int64(len(sentinel)), "evil.txt", "../bot-sentinel.txt", created.User.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ts.Svc.SendBotFile(ctx, created.User.ID, view.ID, evil.ID, "here"); err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/bot-api/files/"+evil.ID, created.Token, ""))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("bot traversal serve = %d, want 404: %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), sentinel) {
		t.Fatal("bot traversal served bytes from outside the uploads dir")
	}
}

// The rate limiter counts requests on entry, so a second concurrent long poll
// of the same bot has to be refused explicitly.
func TestBotApiSecondLongPollIsConflict(t *testing.T) {
	ts := newDomainTestServer(t)
	ctx := context.Background()

	owner := createTestUser(t, ts.Store)
	created, err := ts.Svc.CreateBot(ctx, owner.ID, "poll_bot", "Poll")
	if err != nil {
		t.Fatal(err)
	}

	if !acquireBotPoll(created.User.ID) {
		t.Fatal("the poll slot of a fresh bot is busy")
	}
	defer releaseBotPoll(created.User.ID)

	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/bot-api/getUpdates", created.Token,
		`{"offset":0,"limit":10,"timeout":0}`))

	if rec.Code != http.StatusConflict {
		t.Fatalf("getUpdates = %d, want 409: %s", rec.Code, rec.Body.String())
	}

	// A released slot is reusable.
	releaseBotPoll(created.User.ID)

	if !acquireBotPoll(created.User.ID) {
		t.Fatal("the released poll slot is not reusable")
	}
	releaseBotPoll(created.User.ID)
}

// A bot names itself through the Bot API; a user token is not a bot token, and
// another bot can only rename itself.
func TestBotApiSetDisplayName(t *testing.T) {
	ts := newDomainTestServer(t)
	ctx := context.Background()

	owner := createTestUser(t, ts.Store)
	created, err := ts.Svc.CreateBot(ctx, owner.ID, "names_bot", "")
	if err != nil {
		t.Fatal(err)
	}
	other, err := ts.Svc.CreateBot(ctx, owner.ID, "other_bot", "")
	if err != nil {
		t.Fatal(err)
	}
	// The owner only hears about the name through a shared chat.
	if _, err := ts.Svc.OpenBotChat(ctx, owner.ID, "names_bot"); err != nil {
		t.Fatal(err)
	}
	conn := subscribeUserEvents(t, ts.Hub, owner.ID)

	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/bot-api/setDisplayName",
		created.Token, `{"name":"  Weather  "}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("setDisplayName = %d: %s", rec.Code, rec.Body.String())
	}
	if resp := decodeBody(t, rec); resp["ok"] != true || len(resp) != 1 {
		t.Fatalf("body = %v, want exactly {\"ok\":true}", resp)
	}

	user, ok := ts.Store.GetUserByID(ctx, created.User.ID)
	if !ok || user.DisplayName != "Weather" || user.Username != "names_bot" {
		t.Fatalf("bot user = %+v", user)
	}

	payload, ok := expectEvent(t, conn, "user_updated").(model.PublicUser)
	if !ok || payload.ID != created.User.ID || payload.DisplayName != "Weather" {
		t.Fatalf("user_updated payload = %+v", payload)
	}

	// Another bot's token renames that bot only.
	rec = httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/bot-api/setDisplayName",
		other.Token, `{"name":"Other"}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("second bot setDisplayName = %d: %s", rec.Code, rec.Body.String())
	}
	if user, _ := ts.Store.GetUserByID(ctx, created.User.ID); user.DisplayName != "Weather" {
		t.Fatalf("names_bot display name = %q, changed by another bot", user.DisplayName)
	}

	// A human token is not accepted by the Bot API.
	rec = httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/bot-api/setDisplayName",
		owner.Token, `{"name":"Hacked"}`))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("user token = %d, want 401: %s", rec.Code, rec.Body.String())
	}

	// Validation: empty and overlong names are rejected.
	for _, body := range []string{`{"name":"   "}`, `{"name":"` + strings.Repeat("x", 65) + `"}`} {
		rec = httptest.NewRecorder()
		ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/bot-api/setDisplayName",
			created.Token, body))
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("body %q = %d, want 400: %s", body, rec.Code, rec.Body.String())
		}
	}

	// The rename survives a reload: it is the same users row.
	me := httptest.NewRecorder()
	ts.Handler.ServeHTTP(me, bearerReq(t, http.MethodGet, "/api/bot-api/getMe", created.Token, ""))
	if me.Code != http.StatusOK {
		t.Fatalf("getMe = %d: %s", me.Code, me.Body.String())
	}
	if resp := decodeBody(t, me); resp["result"].(map[string]any)["display_name"] != "Weather" {
		t.Fatalf("getMe = %v", resp)
	}
}

// Deleting a bot is owner-only, hides it everywhere and keeps the history.
func TestDeleteBotEndpoint(t *testing.T) {
	ts := newDomainTestServer(t)
	ctx := context.Background()

	owner := createTestUser(t, ts.Store)
	other, err := ts.Store.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	created, err := ts.Svc.CreateBot(ctx, owner.ID, "drop_bot", "Drop")
	if err != nil {
		t.Fatal(err)
	}
	view, err := ts.Svc.OpenBotChat(ctx, owner.ID, "drop_bot")
	if err != nil {
		t.Fatal(err)
	}
	msg, err := ts.Svc.SendBotMessage(ctx, created.User.ID, view.ID, "keep me", nil)
	if err != nil {
		t.Fatal(err)
	}

	// A foreign account cannot delete the bot.
	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodDelete, "/api/bots/drop_bot", other.Token, ""))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("foreign delete = %d, want 403: %s", rec.Code, rec.Body.String())
	}
	list := httptest.NewRecorder()
	ts.Handler.ServeHTTP(list, bearerReq(t, http.MethodGet, "/api/bots", other.Token, ""))
	if strings.Contains(list.Body.String(), "drop_bot") {
		t.Fatalf("a foreign account sees the bot: %s", list.Body.String())
	}

	rot := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rot, bearerReq(t, http.MethodPost, "/api/bots/drop_bot/token", other.Token, ""))
	if rot.Code != http.StatusForbidden {
		t.Fatalf("foreign rotate = %d, want 403: %s", rot.Code, rot.Body.String())
	}

	rec = httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodDelete, "/api/bots/drop_bot", owner.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("delete = %d: %s", rec.Code, rec.Body.String())
	}
	if resp := decodeBody(t, rec); resp["status"] != "deleted" {
		t.Fatalf("delete body = %v", resp)
	}

	list = httptest.NewRecorder()
	ts.Handler.ServeHTTP(list, bearerReq(t, http.MethodGet, "/api/bots", owner.Token, ""))
	if strings.Contains(list.Body.String(), "drop_bot") {
		t.Fatalf("the deleted bot is still listed: %s", list.Body.String())
	}

	// The Bot API refuses the retired token.
	api := httptest.NewRecorder()
	ts.Handler.ServeHTTP(api, bearerReq(t, http.MethodGet, "/api/bot-api/getMe", created.Token, ""))
	if api.Code != http.StatusUnauthorized {
		t.Fatalf("deleted bot getMe = %d, want 401: %s", api.Code, api.Body.String())
	}

	// The chat and its history are intact.
	if chat, ok := ts.Store.GetChat(ctx, view.ID); !ok || len(chat.Members) != 2 {
		t.Fatalf("chat after delete = %+v ok=%v", chat, ok)
	}
	if stored, err := ts.Store.GetMessage(ctx, view.ID, msg.ID); err != nil || stored.Text != "keep me" {
		t.Fatalf("message after delete = %+v err=%v", stored, err)
	}

	// Repeating the delete is a 403, not a success.
	rec = httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodDelete, "/api/bots/drop_bot", owner.Token, ""))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("second delete = %d, want 403: %s", rec.Code, rec.Body.String())
	}
}

// The owner-facing bot mutations share one IP limiter; reading the list does
// not consume it.
func TestBotManagementIsRateLimited(t *testing.T) {
	rl := &RateLimiters{
		Extractor: ratelimit.NewClientIPExtractor(nil),
		BotManage: ratelimit.New(1, time.Minute, 100),
	}
	t.Cleanup(func() { rl.BotManage.Close() })
	transport := newTransportTestServerWithRL(t, rl)

	for i := range 2 {
		rec := httptest.NewRecorder()
		transport.Handler().ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/bots", "", `{"username":"x_bot"}`))

		if i == 0 && rec.Code == http.StatusTooManyRequests {
			t.Fatalf("the first create was throttled: %s", rec.Body.String())
		}
		if i == 1 && rec.Code != http.StatusTooManyRequests {
			t.Fatalf("second create = %d, want 429: %s", rec.Code, rec.Body.String())
		}
	}

	// Every mutation route is counted, not just creation.
	rec := httptest.NewRecorder()
	transport.Handler().ServeHTTP(rec, bearerReq(t, http.MethodDelete, "/api/bots/x_bot", "", ""))
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("delete = %d, want 429: %s", rec.Code, rec.Body.String())
	}

	// Token rotation shares the same bucket.
	rec = httptest.NewRecorder()
	transport.Handler().ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/bots/x_bot/token", "", ""))
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("rotate = %d, want 429: %s", rec.Code, rec.Body.String())
	}

	// The read stays available; the Bot API has its own limiter.
	rec = httptest.NewRecorder()
	transport.Handler().ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/bots", "", ""))
	if rec.Code == http.StatusTooManyRequests {
		t.Fatalf("listing was throttled: %s", rec.Body.String())
	}
}

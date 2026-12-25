package transport

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"fast_chat/model"
)

// privateChatWithBob opens a private chat between alice and a fresh bob and
// returns the chat id.
func privateChatWithBob(t *testing.T, ts *domainTestServer, alice *model.User) string {
	t.Helper()

	bob, err := ts.Store.CreateUser(t.Context(), "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/chats", alice.Token,
		`{"type":"private","withUserId":"`+bob.ID+`"}`))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create chat: %d: %s", rec.Code, rec.Body.String())
	}

	chatID, _ := decodeBody(t, rec)["chat"].(map[string]any)["id"].(string)

	return chatID
}

// An idempotent retry of an already stored message is not a creation: the
// outbox must be told that with 200, not with 201.
func TestSendMessageRetryAnswersOK(t *testing.T) {
	ts := newDomainTestServer(t)
	alice := createTestUser(t, ts.Store)
	chatID := privateChatWithBob(t, ts, alice)

	const body = `{"id":"retry-1","text":"hello"}`

	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/chats/"+chatID+"/messages", alice.Token, body))
	if rec.Code != http.StatusCreated {
		t.Fatalf("first send: %d: %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/chats/"+chatID+"/messages", alice.Token, body))
	if rec.Code != http.StatusOK {
		t.Fatalf("retry: status = %d, want 200: %s", rec.Code, rec.Body.String())
	}
}

// Editing with only {"text": "..."} must not require optional location/encryption fields.
func TestEditMessageAcceptsTextOnlyBody(t *testing.T) {
	ts := newDomainTestServer(t)
	alice := createTestUser(t, ts.Store)
	chatID := privateChatWithBob(t, ts, alice)

	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/chats/"+chatID+"/messages", alice.Token,
		`{"id":"m-edit-1","text":"hello"}`))
	if rec.Code != http.StatusCreated {
		t.Fatalf("send: status = %d: %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPatch, "/api/chats/"+chatID+"/messages/m-edit-1", alice.Token,
		`{"text":"edited"}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("edit: status = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	msg, ok := decodeBody(t, rec)["message"].(map[string]any)
	if !ok || msg["text"] != "edited" {
		t.Fatalf("edited message = %v", decodeBody(t, rec)["message"])
	}
}

// The client message id is bounded before it becomes a primary key.
func TestSendMessageRejectsAnOverlongID(t *testing.T) {
	ts := newDomainTestServer(t)
	alice := createTestUser(t, ts.Store)
	chatID := privateChatWithBob(t, ts, alice)

	long := make([]byte, 200)
	for i := range long {
		long[i] = 'x'
	}

	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/chats/"+chatID+"/messages", alice.Token,
		`{"id":"`+string(long)+`","text":"hello"}`))
	if rec.Code != http.StatusBadRequest && rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("over-long id: status = %d, want 400/422: %s", rec.Code, rec.Body.String())
	}
}

// The message id is relayed to the peers as a path segment. A "?", a slash or
// a fragment in it would retarget the federated request, so such an id is
// refused before anything is stored.
func TestSendMessageRejectsAnUnsafeID(t *testing.T) {
	ts := newDomainTestServer(t)
	alice := createTestUser(t, ts.Store)
	chatID := privateChatWithBob(t, ts, alice)

	for _, id := range []string{"V?x", "a/b", "a#b", "a b", ".", "..", "a%2Fb"} {
		rec := httptest.NewRecorder()
		ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/chats/"+chatID+"/messages", alice.Token,
			`{"id":"`+id+`","text":"hello"}`))
		if rec.Code != http.StatusBadRequest {
			t.Errorf("id %q: status = %d, want 400: %s", id, rec.Code, rec.Body.String())
		}
	}

	var stored int64
	if err := ts.Store.DB().Model(&model.Message{}).Where("chat_id = ?", chatID).Count(&stored).Error; err != nil {
		t.Fatal(err)
	}
	if stored != 0 {
		t.Fatalf("stored %d messages with an unsafe id", stored)
	}
}

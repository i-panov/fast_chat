package transport

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"fast_chat/model"
)

func createPinTestUser(t *testing.T, ts *domainTestServer, nick string) *model.User {
	t.Helper()

	user, err := ts.Store.CreateUser(
		context.Background(), nick+"@test.local", nick, "localhost:8080", time.Hour,
	)
	if err != nil {
		t.Fatal(err)
	}

	if _, err := ts.Store.EnsureSelfChat(context.Background(), user.ID); err != nil {
		t.Fatal(err)
	}

	return user
}

func TestChatPinEndpoint(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler

	alice := createPinTestUser(t, ts, "alice")
	bob := createPinTestUser(t, ts, "bob")
	carol := createPinTestUser(t, ts, "carol")

	chat, err := ts.Store.CreateChat(context.Background(), alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPut, "/api/chats/"+chat.ID+"/pin", alice.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("pin: status = %d: %s", rec.Code, rec.Body.String())
	}
	if got := decodeBody(t, rec)["status"]; got != "pinned" {
		t.Fatalf("pin status = %v, want pinned", got)
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodDelete, "/api/chats/"+chat.ID+"/pin", alice.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("unpin: status = %d: %s", rec.Code, rec.Body.String())
	}
	if got := decodeBody(t, rec)["status"]; got != "unpinned" {
		t.Fatalf("unpin status = %v, want unpinned", got)
	}

	// A member who is not in the chat cannot pin it.
	foreign, err := ts.Store.CreateChat(context.Background(), bob.ID, carol.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPut, "/api/chats/"+foreign.ID+"/pin", alice.Token, ""))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("pin of a foreign chat: status = %d, want 403: %s", rec.Code, rec.Body.String())
	}
}

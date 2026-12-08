package transport

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"fast_chat/federation"
	"fast_chat/model"
	"fast_chat/service"
)

// fakeDeadLetterFederation is a canned dead-letter queue. It satisfies the
// service's federation sender (URL+Request) plus the optional dead-letter
// provider interface, so the test plants queue entries without touching
// outbox semantics (order, retries and DLQ logic stay in the federation
// package).
type fakeDeadLetterFederation struct {
	letters  []federation.DeadLetter
	overflow int
}

func (f *fakeDeadLetterFederation) URL(remoteServer, path string) string {
	return "https://" + remoteServer + path
}

func (f *fakeDeadLetterFederation) Request(context.Context, string, string, any) ([]byte, error) {
	return nil, nil
}

func (f *fakeDeadLetterFederation) DeadLetters() []federation.DeadLetter {
	return append([]federation.DeadLetter(nil), f.letters...)
}

func (f *fakeDeadLetterFederation) DeadLetterDropped() int {
	return f.overflow
}

type adminDeadLettersPage struct {
	Items []struct {
		Peer      string `json:"peer"`
		Method    string `json:"method"`
		Path      string `json:"path"`
		Attempts  int    `json:"attempts"`
		Reason    string `json:"reason"`
		DroppedAt string `json:"droppedAt"`
	} `json:"items"`
	DroppedOverflow int `json:"droppedOverflow"`
}

func TestAdminFederationDeadLetters(t *testing.T) {
	droppedAt := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	fed := &fakeDeadLetterFederation{
		letters: []federation.DeadLetter{
			{
				Op: model.FederationOp{
					RemoteServer: "peer.test",
					Method:       http.MethodPost,
					Path:         "/api/federated/chats/chat-1/messages",
					Attempts:     50,
				},
				Reason:    "too many attempts",
				DroppedAt: droppedAt,
			},
		},
		overflow: 2,
	}

	st := newTestStore(t)
	hub := newTestHub()
	svc := service.New(st, testAPIConfig(), hub, nil)
	svc.SetFederationClient(fed)
	tr := New(&Deps{Hub: hub, Store: st, Svc: svc, Cfg: testAPIConfig()})

	admin := createTestUser(t, st)
	plain, err := st.CreateUser(context.Background(), "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	// Non-administrators are rejected like on every other admin endpoint.
	rec := adminRequest(t, tr, http.MethodGet, "/api/admin/federation/dead-letters", plain.Token, "")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("non-admin dead-letters = %d, want 403: %s", rec.Code, rec.Body.String())
	}

	if err := st.AdminSetUserAdmin(context.Background(), admin.ID, true, nil); err != nil {
		t.Fatal(err)
	}

	rec = adminRequest(t, tr, http.MethodGet, "/api/admin/federation/dead-letters", admin.Token, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("admin dead-letters = %d: %s", rec.Code, rec.Body.String())
	}

	var page adminDeadLettersPage
	if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
		t.Fatal(err)
	}
	if page.DroppedOverflow != 2 {
		t.Errorf("droppedOverflow = %d, want 2", page.DroppedOverflow)
	}
	if len(page.Items) != 1 {
		t.Fatalf("items = %+v, want exactly one dead letter", page.Items)
	}
	item := page.Items[0]
	if item.Peer != "peer.test" {
		t.Errorf("peer = %q, want peer.test", item.Peer)
	}
	if item.Method != http.MethodPost {
		t.Errorf("method = %q, want POST", item.Method)
	}
	if item.Path != "/api/federated/chats/chat-1/messages" {
		t.Errorf("path = %q, want the dropped op path", item.Path)
	}
	if item.Attempts != 50 {
		t.Errorf("attempts = %d, want 50", item.Attempts)
	}
	if item.Reason != "too many attempts" {
		t.Errorf("reason = %q, want the drop reason", item.Reason)
	}
	if item.DroppedAt == "" {
		t.Error("item has no droppedAt timestamp")
	} else if ts, err := time.Parse(time.RFC3339, item.DroppedAt); err != nil || !ts.Equal(droppedAt) {
		t.Errorf("droppedAt = %q (err %v), want %v", item.DroppedAt, err, droppedAt)
	}
}

// An empty dead-letter queue is a valid answer, not a 404 or a 500: the
// operator polls this endpoint and null would crash the list rendering.
func TestAdminFederationDeadLettersEmpty(t *testing.T) {
	tr, st := newAdminTransport(t)
	admin := createTestUser(t, st)
	if err := st.AdminSetUserAdmin(context.Background(), admin.ID, true, nil); err != nil {
		t.Fatal(err)
	}

	rec := adminRequest(t, tr, http.MethodGet, "/api/admin/federation/dead-letters", admin.Token, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("empty dead-letters = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"items":[]`) {
		t.Errorf("empty body = %s, want an empty items array, not null", rec.Body.String())
	}
}

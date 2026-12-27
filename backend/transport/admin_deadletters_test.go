package transport

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"fast_chat/model"
	"fast_chat/service"
	"fast_chat/store"
)

// fakeDeadLetterFederation answers as the federation sender and records the
// replayed operations. The queue listing itself reads the durable table, so the
// test plants rows through the store.
type fakeDeadLetterFederation struct {
	overflow int
	replayed []string
}

func (f *fakeDeadLetterFederation) URL(remoteServer, path string) string {
	return "https://" + remoteServer + path
}

func (f *fakeDeadLetterFederation) Request(context.Context, string, string, any) ([]byte, error) {
	return nil, nil
}

func (f *fakeDeadLetterFederation) DeadLetterDropped() int {
	return f.overflow
}

func (f *fakeDeadLetterFederation) EnqueueRaw(_ context.Context, remoteServer, method, path string, body []byte) {
	f.replayed = append(f.replayed, remoteServer+" "+method+" "+path+" "+string(body))
}

func (f *fakeDeadLetterFederation) WakeOutbox() {}

type adminDeadLettersPage struct {
	Items []struct {
		ID        string `json:"id"`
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
	fed := &fakeDeadLetterFederation{overflow: 2}

	st := newTestStore(t)
	hub := newTestHub()
	svc := service.New(st, testAPIConfig(), hub, nil)
	svc.SetFederationClient(fed)
	tr := New(&Deps{Hub: hub, Store: st, Svc: svc, Cfg: testAPIConfig()})

	letter := &model.FederationDeadLetter{
		RemoteServer: "peer.test",
		Method:       http.MethodPost,
		Path:         "/api/federated/chats/chat-1/messages",
		Body:         `{"id":"m1"}`,
		Attempts:     50,
		Reason:       "too many attempts",
		CreatedAt:    droppedAt.Add(-time.Hour),
		DroppedAt:    droppedAt,
	}
	if err := st.AddFederationDeadLetter(context.Background(), letter); err != nil {
		t.Fatal(err)
	}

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
	assertDeadLetterItem(t, page, droppedAt)

	assertDeadLetterReplay(t, tr, st, fed, admin.Token, page.Items[0].ID)
}

// assertDeadLetterItem checks the wire shape of the listed dead letter.
func assertDeadLetterItem(t *testing.T, page adminDeadLettersPage, droppedAt time.Time) {
	t.Helper()

	if page.DroppedOverflow != 2 {
		t.Errorf("droppedOverflow = %d, want 2", page.DroppedOverflow)
	}
	if len(page.Items) != 1 {
		t.Fatalf("items = %+v, want exactly one dead letter", page.Items)
	}

	item := page.Items[0]
	if item.ID == "" {
		t.Error("the item has no id, so it cannot be replayed")
	}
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

// assertDeadLetterReplay replays the letter and checks the whole round trip:
// the operation goes back to the outbox with its stored body, the row leaves
// the queue, the action lands in the audit log, and a second replay is a 404.
func assertDeadLetterReplay(t *testing.T, tr *Transport, st *store.Store, _ *fakeDeadLetterFederation, token, letterID string) {
	t.Helper()

	rec := adminRequest(t, tr, http.MethodPost, "/api/admin/federation/dead-letters/"+letterID+"/replay", token, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("replay = %d: %s", rec.Code, rec.Body.String())
	}
	var ops []model.FederationOp
	if err := st.DB().Where("remote_server = ?", "peer.test").Find(&ops).Error; err != nil {
		t.Fatal(err)
	}
	if len(ops) != 1 || ops[0].Method != http.MethodPost ||
		ops[0].Path != "/api/federated/chats/chat-1/messages" || ops[0].Body != `{"id":"m1"}` {

		t.Fatalf("replayed ops = %+v", ops)
	}

	if _, err := st.GetFederationDeadLetter(context.Background(), letterID); err == nil {
		t.Fatal("the replayed dead letter is still queued")
	}

	audit, err := st.AdminListAudit(context.Background(), 10)
	if err != nil {
		t.Fatal(err)
	}

	found := false
	for i := range audit {
		entry := &audit[i]
		if entry.Action == "federation.dead_letter.replay" && entry.TargetID == letterID {
			found = true
		}
	}
	if !found {
		t.Fatalf("the replay is missing from the audit log: %+v", audit)
	}

	rec = adminRequest(t, tr, http.MethodPost, "/api/admin/federation/dead-letters/"+letterID+"/replay", token, "")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("second replay = %d, want 404: %s", rec.Code, rec.Body.String())
	}
}

// A non-administrator cannot requeue operations.
func TestAdminReplayFederationDeadLetterIsAdminOnly(t *testing.T) {
	fed := &fakeDeadLetterFederation{}
	st := newTestStore(t)
	hub := newTestHub()
	svc := service.New(st, testAPIConfig(), hub, nil)
	svc.SetFederationClient(fed)
	tr := New(&Deps{Hub: hub, Store: st, Svc: svc, Cfg: testAPIConfig()})

	letter := &model.FederationDeadLetter{
		RemoteServer: "peer.test", Method: http.MethodPost, Path: "/api/federated/groups",
		CreatedAt: time.Now().UTC(), DroppedAt: time.Now().UTC(),
	}
	if err := st.AddFederationDeadLetter(context.Background(), letter); err != nil {
		t.Fatal(err)
	}

	plain, err := st.CreateUser(context.Background(), "carol@test.local", "carol", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	rec := adminRequest(t, tr, http.MethodPost, "/api/admin/federation/dead-letters/"+letter.ID+"/replay", plain.Token, "")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("non-admin replay = %d, want 403: %s", rec.Code, rec.Body.String())
	}
	if len(fed.replayed) != 0 {
		t.Fatal("a non-admin replay reached the outbox")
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

package service

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

	"fast_chat/model"
	"fast_chat/store"
)

// stubDeadLetterFederation answers as the federation sender and records the
// replayed operations. The queue itself is a table now, so the test plants rows
// through the store and checks the mapping.
type stubDeadLetterFederation struct {
	overflow int
	replayed []string
	woken    int
}

func (f *stubDeadLetterFederation) URL(remoteServer, path string) string {
	return "https://" + remoteServer + path
}

func (f *stubDeadLetterFederation) Request(context.Context, string, string, any) ([]byte, error) {
	return nil, nil
}

func (f *stubDeadLetterFederation) DeadLetterDropped() int {
	return f.overflow
}

func (f *stubDeadLetterFederation) EnqueueRaw(_ context.Context, remoteServer, method, path string, body []byte) {
	f.replayed = append(f.replayed, remoteServer+" "+method+" "+path+" "+string(body))
}

func (f *stubDeadLetterFederation) WakeOutbox() {
	f.woken++
}

func TestAdminListFederationDeadLetters(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	alice, _ := newAdminUser(t, s, "alice")

	// The role check lives in the service, so a transport mistake cannot
	// expose the queue.
	if _, err := s.AdminListFederationDeadLetters(ctx, alice.ID); !errors.Is(err, ErrAdminRequired) {
		t.Fatalf("err = %v, want ErrAdminRequired", err)
	}

	if err := s.repos.Admin.AdminSetUserAdmin(ctx, alice.ID, true, nil); err != nil {
		t.Fatal(err)
	}

	// An empty queue is a valid answer, not an error.
	page, err := s.AdminListFederationDeadLetters(ctx, alice.ID)
	if err != nil {
		t.Fatal(err)
	}
	if page.Items == nil || len(page.Items) != 0 || page.DroppedOverflow != 0 {
		t.Fatalf("page = %+v, want an empty list with zero overflow", page)
	}

	droppedAt := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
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
	if err := s.repos.Federation.AddFederationDeadLetter(ctx, letter); err != nil {
		t.Fatal(err)
	}

	s.SetFederationClient(&stubDeadLetterFederation{overflow: 3})

	page, err = s.AdminListFederationDeadLetters(ctx, alice.ID)
	if err != nil {
		t.Fatal(err)
	}
	if page.DroppedOverflow != 3 {
		t.Errorf("droppedOverflow = %d, want 3", page.DroppedOverflow)
	}
	if len(page.Items) != 1 {
		t.Fatalf("items = %+v, want one dead letter", page.Items)
	}
	item := page.Items[0]
	want := AdminDeadLetterView{
		ID:        letter.ID,
		Peer:      "peer.test",
		Method:    http.MethodPost,
		Path:      "/api/federated/chats/chat-1/messages",
		Attempts:  50,
		Reason:    "too many attempts",
		DroppedAt: droppedAt,
	}
	if item != want {
		t.Errorf("item = %+v, want %+v", item, want)
	}
}

// A replay is an operator action: it is refused to non-admins, refused for an
// unknown row, and puts the stored operation back into the outbox as is.
func TestAdminReplayFederationDeadLetter(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	alice, _ := newAdminUser(t, s, "alice")

	letter := &model.FederationDeadLetter{
		RemoteServer: "peer.test", Method: http.MethodPatch,
		Path: "/api/federated/chats/chat-1/messages/m1",
		Body: `{"text":"fixed"}`, CreatedAt: time.Now().UTC(), DroppedAt: time.Now().UTC(),
	}
	if err := s.repos.Federation.AddFederationDeadLetter(ctx, letter); err != nil {
		t.Fatal(err)
	}

	fed := &stubDeadLetterFederation{}
	s.SetFederationClient(fed)

	if err := s.AdminReplayFederationDeadLetter(ctx, alice.ID, letter.ID); !errors.Is(err, ErrAdminRequired) {
		t.Fatalf("err = %v, want ErrAdminRequired", err)
	}

	if err := s.repos.Admin.AdminSetUserAdmin(ctx, alice.ID, true, nil); err != nil {
		t.Fatal(err)
	}

	if err := s.AdminReplayFederationDeadLetter(ctx, alice.ID, "missing"); !errors.Is(err, ErrAdminDeadLetterNotFound) {
		t.Fatalf("missing letter err = %v, want ErrAdminDeadLetterNotFound", err)
	}

	if err := s.AdminReplayFederationDeadLetter(ctx, alice.ID, letter.ID); err != nil {
		t.Fatal(err)
	}
	var ops []model.FederationOp
	if err := s.testDB().Find(&ops).Error; err != nil {
		t.Fatal(err)
	}
	if len(ops) != 1 || ops[0].RemoteServer != "peer.test" || ops[0].Method != http.MethodPatch ||
		ops[0].Path != "/api/federated/chats/chat-1/messages/m1" || ops[0].Body != `{"text":"fixed"}` {

		t.Fatalf("replayed ops = %+v, want one stored operation", ops)
	}
	if fed.woken != 1 {
		t.Fatalf("outbox wake count = %d, want 1", fed.woken)
	}

	if _, err := s.repos.Federation.GetFederationDeadLetter(ctx, letter.ID); !errors.Is(err, store.ErrFederationDeadLetterNotFound) {
		t.Fatalf("the replayed letter is still queued: %v", err)
	}
}

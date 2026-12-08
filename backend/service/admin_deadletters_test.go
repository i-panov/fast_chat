package service

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

	"fast_chat/federation"
	"fast_chat/model"
)

// stubDeadLetterFederation plants dead letters without a real peer: the
// queue semantics stay in the federation package, the service only maps.
type stubDeadLetterFederation struct {
	letters  []federation.DeadLetter
	overflow int
}

func (f *stubDeadLetterFederation) URL(remoteServer, path string) string {
	return "https://" + remoteServer + path
}

func (f *stubDeadLetterFederation) Request(context.Context, string, string, any) ([]byte, error) {
	return nil, nil
}

func (f *stubDeadLetterFederation) DeadLetters() []federation.DeadLetter {
	return append([]federation.DeadLetter(nil), f.letters...)
}

func (f *stubDeadLetterFederation) DeadLetterDropped() int {
	return f.overflow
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

	// Without a dead-letter queue the answer is an empty list, not an error.
	if err := s.store.AdminSetUserAdmin(ctx, alice.ID, true, nil); err != nil {
		t.Fatal(err)
	}
	page, err := s.AdminListFederationDeadLetters(ctx, alice.ID)
	if err != nil {
		t.Fatal(err)
	}
	if page.Items == nil || len(page.Items) != 0 || page.DroppedOverflow != 0 {
		t.Fatalf("page = %+v, want an empty list with zero overflow", page)
	}

	droppedAt := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	s.SetFederationClient(&stubDeadLetterFederation{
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
		overflow: 3,
	})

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

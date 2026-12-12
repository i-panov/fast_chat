package store

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"fast_chat/model"
)

// The outbox keeps the order of the operations of one peer: a failed
// operation blocks the queue of its peer until it is delivered, also across
// the ticks. Without that barrier the message of a chat would be sent before
// the chat itself, and the peer would answer 404.
func TestDueFederationOpsBlocksTheQueueOfAPeer(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	first := &model.FederationOp{
		RemoteServer: "peer.test",
		Method:       "POST",
		Path:         "/first",
	}
	if err := s.EnqueueFederationOp(ctx, first); err != nil {
		t.Fatal(err)
	}

	second := &model.FederationOp{
		RemoteServer: "peer.test",
		Method:       "POST",
		Path:         "/second",
	}
	if err := s.EnqueueFederationOp(ctx, second); err != nil {
		t.Fatal(err)
	}

	other := &model.FederationOp{
		RemoteServer: "other.test",
		Method:       "POST",
		Path:         "/other",
	}
	if err := s.EnqueueFederationOp(ctx, other); err != nil {
		t.Fatal(err)
	}

	// The first operation fails and is postponed.
	if err := s.RescheduleFederationOp(ctx, first.ID, 1, time.Now().UTC().Add(time.Minute), "boom"); err != nil {
		t.Fatal(err)
	}

	ops, err := s.DueFederationOps(ctx, 10)
	if err != nil {
		t.Fatal(err)
	}

	if len(ops) != 1 || ops[0].ID != other.ID {
		t.Fatalf("due operations = %+v, want only the operation of the other peer", ops)
	}

	// Once the failed operation is due again, the queue of the peer moves on
	// as a whole.
	if err := s.RescheduleFederationOp(ctx, first.ID, 1, time.Now().UTC().Add(-time.Second), "boom"); err != nil {
		t.Fatal(err)
	}

	ops, err = s.DueFederationOps(ctx, 10)
	if err != nil {
		t.Fatal(err)
	}

	if len(ops) < 2 {
		t.Fatalf("due operations = %+v, want the operations of the peer", ops)
	}

	if ops[0].Path != "/first" || ops[1].Path != "/second" {
		t.Fatalf("the operations of the peer are out of order: %+v", ops)
	}
}

func TestFederationCursor(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	// A peer that was never polled starts at the epoch.
	if got := s.GetFederationCursor(ctx, "peer.test"); got.Unix() != 0 {
		t.Errorf("cursor of an unknown peer = %v, want the epoch", got)
	}

	now := time.Now().UTC().Truncate(time.Second)
	if err := s.SetFederationCursor(ctx, "peer.test", now); err != nil {
		t.Fatal(err)
	}

	got := s.GetFederationCursor(ctx, "peer.test")
	if !got.Equal(now) {
		t.Errorf("cursor = %v, want %v", got, now)
	}

	// The cursor moves forward.
	later := now.Add(time.Minute)
	if err := s.SetFederationCursor(ctx, "peer.test", later); err != nil {
		t.Fatal(err)
	}

	if got := s.GetFederationCursor(ctx, "peer.test"); !got.Equal(later) {
		t.Errorf("cursor = %v, want %v", got, later)
	}
}

// A storage failure while listing the shared chats must reach the caller: an
// empty list would look like "nothing changed" and let the peer's catch-up
// advance past changes this server never read.
func TestGetFederatedChatIDsReportsFailure(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	chat, err := s.CreateChat(ctx, testAlice, testBob, "")
	if err != nil {
		t.Fatal(err)
	}

	ids, err := s.GetFederatedChatIDs(ctx, "test")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(ids) != 1 || ids[0] != chat.ID {
		t.Fatalf("ids = %v, want [%s]", ids, chat.ID)
	}

	// The member subquery is what breaks; the chat table alone would still
	// answer.
	if err := s.db.Exec("ALTER TABLE chat_members RENAME TO chat_members_gone").Error; err != nil {
		t.Fatal(err)
	}

	if _, err := s.GetFederatedChatIDs(ctx, "test"); err == nil {
		t.Fatal("a broken lookup reported no error")
	}
}

// The durable dead-letter queue keeps newest first, deletes on replay and
// evicts the oldest rows beyond its bound.
func TestFederationDeadLetters(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	base := time.Now().UTC().Add(-time.Hour)

	ids := make([]string, 0, federationDeadLetterLimit+3)
	for i := range federationDeadLetterLimit + 3 {
		letter := &model.FederationDeadLetter{
			RemoteServer: "peer.test", Method: "POST", Path: "/api/federated/chats",
			Attempts: i, Reason: "test",
			CreatedAt: base.Add(time.Duration(i) * time.Second),
			DroppedAt: base.Add(time.Duration(i) * time.Second),
		}
		if err := s.AddFederationDeadLetter(ctx, letter); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, letter.ID)
	}

	letters, err := s.ListFederationDeadLetters(ctx, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(letters) != federationDeadLetterLimit {
		t.Fatalf("stored %d letters, want the bound %d", len(letters), federationDeadLetterLimit)
	}
	// Newest first, and the oldest rows are the ones evicted.
	if letters[0].Attempts != federationDeadLetterLimit+2 {
		t.Errorf("first letter attempts = %d, want the newest", letters[0].Attempts)
	}
	if _, err := s.GetFederationDeadLetter(ctx, ids[0]); !errors.Is(err, ErrFederationDeadLetterNotFound) {
		t.Fatalf("the oldest letter survived the bound: %v", err)
	}

	if err := s.DeleteFederationDeadLetter(ctx, letters[0].ID); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteFederationDeadLetter(ctx, letters[0].ID); !errors.Is(err, ErrFederationDeadLetterNotFound) {
		t.Fatalf("second delete err = %v, want ErrFederationDeadLetterNotFound", err)
	}
}

// A cursor or a retry instant that arrives with a foreign offset is stored in
// UTC: the outbox and the catch-up compare stored text against a UTC now, and
// a local-zone value would be ordered by wall-clock digits.
func TestFederationTimesAreStoredInUTC(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	zone := time.FixedZone("plus3", 3*60*60)
	at := time.Date(2026, 12, 12, 15, 0, 0, 0, zone)

	mustStore := func(err error) {
		t.Helper()

		if err != nil {
			t.Fatal(err)
		}
	}

	mustStore(s.SetFederationCursor(ctx, "peer.test", at))
	mustStore(s.EnqueueFederationOp(ctx, &model.FederationOp{
		ID: "op-1", RemoteServer: "peer.test", Method: "POST", Path: "/x",
		NextAttemptAt: at.Add(time.Minute), CreatedAt: at,
	}))
	mustStore(s.RescheduleFederationOp(ctx, "op-1", 1, at.Add(time.Hour), "boom"))

	var cursor, retry string
	if err := s.DB().Raw("SELECT quote(last_sync_at) FROM federation_cursors WHERE remote_server = 'peer.test'").
		Scan(&cursor).Error; err != nil {
		t.Fatal(err)
	}
	if err := s.DB().Raw("SELECT quote(next_attempt_at) FROM federation_ops WHERE id = 'op-1'").
		Scan(&retry).Error; err != nil {
		t.Fatal(err)
	}

	for name, stored := range map[string]string{"cursor": cursor, "retry": retry} {
		if !strings.HasSuffix(stored, "+00:00'") {
			t.Errorf("%s stored as %s, want a UTC instant", name, stored)
		}
	}
}

package store

import (
	"context"
	"testing"
	"time"

	"fast_chat/model"
)

// mustNoErr fails the test on unexpected errors: the focused tests
// below assert delta payloads, not plumbing, so every setup error is fatal
// the same way.
func mustNoErr(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// seedReactionScope builds two chats (alice+bob, alice+carol) with two
// messages in the first, one in the second, plus bob's reactions on m1 (t1)
// and m2 (t2) and an out-of-scope reaction on m3 (t3).
// reactionScope carries the shared inputs of the focused reactions tests
// so no call site destructures a long tuple (dogsled caps blank identifiers).
type reactionScope struct {
	s           *Store
	ctx         context.Context
	chat, other *model.Chat
	m1, m2, m3  *model.Message
	base        time.Time
	t1, t2, t3  time.Time
}

func seedReactionScope(t *testing.T) reactionScope {
	t.Helper()
	s := newTestStore(t)
	ctx := context.Background()

	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	createTestUser(t, s, "carol")
	var err error
	chat, err := s.CreateChat(ctx, testAlice, testBob, "")
	mustNoErr(t, err)
	// A different member pair: CreateChat is idempotent per pair, so reusing
	// alice+bob would return the same chat.
	other, err := s.CreateChat(ctx, testAlice, testCarol, "")
	mustNoErr(t, err)
	m1, _, err := s.AddMessage(ctx, chat.ID, "", testAlice, "alice", "one", "", "", nil, false, "")
	mustNoErr(t, err)
	m2, _, err := s.AddMessage(ctx, chat.ID, "", testAlice, "alice", "two", "", "", nil, false, "")
	mustNoErr(t, err)
	m3, _, err := s.AddMessage(ctx, other.ID, "", testAlice, "alice", "other", "", "", nil, false, "")
	mustNoErr(t, err)

	base := time.Date(2026, time.May, 1, 12, 0, 0, 0, time.UTC)
	t1 := base.Add(time.Second)
	t2 := base.Add(2 * time.Second)
	t3 := base.Add(3 * time.Second)
	mustNoErr(t, s.AddMessageReactionAt(ctx, m1.ID, testBob, "👍", t1))
	mustNoErr(t, s.AddMessageReactionAt(ctx, m2.ID, testBob, "🔥", t2))
	// Out-of-scope chat: must never leak into the delta.
	mustNoErr(t, s.AddMessageReactionAt(ctx, m3.ID, testBob, "👍", t3))
	return reactionScope{
		s: s, ctx: ctx, chat: chat, other: other,
		m1: m1, m2: m2, m3: m3, base: base, t1: t1, t2: t2, t3: t3,
	}
}

// Reaction aggregates are authoritative REPLACE state: one row per message
// whose adds or removals changed since the cursor, with UpdatedAt as the max
// of those instants.
func TestReactionAggregatesScoped(t *testing.T) {
	fx := seedReactionScope(t)
	s, ctx, chat, m1, m2, base, t1 := fx.s, fx.ctx, fx.chat, fx.m1, fx.m2, fx.base, fx.t1

	page, err := s.ReactionAggregatesChangedSince(ctx, []string{chat.ID}, base, "", 10)
	mustNoErr(t, err)
	if len(page.Rows) != 2 {
		t.Fatalf("rows = %+v, want 2 scoped aggregates", page.Rows)
	}
	if page.Rows[0].MessageID != m1.ID || page.Rows[1].MessageID != m2.ID {
		t.Fatalf("order = %+v, want [m1 m2] by UpdatedAt", page.Rows)
	}
	if page.Rows[0].ChatID != chat.ID {
		t.Fatalf("m1 chat = %q, want %q", page.Rows[0].ChatID, chat.ID)
	}
	if !page.Rows[0].UpdatedAt.Equal(t1) {
		t.Fatalf("m1 updatedAt = %v, want %v", page.Rows[0].UpdatedAt, t1)
	}
	if page.HasMore {
		t.Error("HasMore = true for a partial page")
	}
}

// A removal moves the message cursor to the removal instant and the row
// stays (empty aggregate = REPLACE), even though no live row is left;
// re-adding clears the tombstone and moves the cursor again.
func TestReactionAggregateRemovalAndReadd(t *testing.T) {
	fx := seedReactionScope(t)
	s, ctx, chat, m1, m2, base, t2 := fx.s, fx.ctx, fx.chat, fx.m1, fx.m2, fx.base, fx.t2

	t4 := base.Add(4 * time.Second)
	mustNoErr(t, s.RemoveMessageReactionAt(ctx, m1.ID, testBob, "👍", t4))
	page, err := s.ReactionAggregatesChangedSince(ctx, []string{chat.ID}, t2, m2.ID, 10)
	mustNoErr(t, err)
	if len(page.Rows) != 1 || page.Rows[0].MessageID != m1.ID {
		t.Fatalf("rows after removal = %+v, want [m1]", page.Rows)
	}
	if !page.Rows[0].UpdatedAt.Equal(t4) {
		t.Fatalf("m1 updatedAt = %v, want removal instant %v", page.Rows[0].UpdatedAt, t4)
	}

	t5 := base.Add(5 * time.Second)
	mustNoErr(t, s.AddMessageReactionAt(ctx, m1.ID, testAlice, "👍", t5))
	page, err = s.ReactionAggregatesChangedSince(ctx, []string{chat.ID}, t4, "", 10)
	mustNoErr(t, err)
	if len(page.Rows) != 1 || !page.Rows[0].UpdatedAt.Equal(t5) {
		t.Fatalf("rows after re-add = %+v, want m1 at %v", page.Rows, t5)
	}
}

// Same-instant aggregates page by the message-id tiebreaker to an empty end,
// and an empty scope is an empty page rather than an error.
func TestReactionAggregatesKeysetPagingAndEmptyScope(t *testing.T) {
	fx := seedReactionScope(t)
	s, ctx, chat, m1, m2, base := fx.s, fx.ctx, fx.chat, fx.m1, fx.m2, fx.base

	t6 := base.Add(6 * time.Second)
	mustNoErr(t, s.AddMessageReactionAt(ctx, m1.ID, testBob, "🎉", t6))
	mustNoErr(t, s.AddMessageReactionAt(ctx, m2.ID, testAlice, "🎉", t6))
	first, err := s.ReactionAggregatesChangedSince(ctx, []string{chat.ID}, base.Add(5*time.Second), "", 1)
	mustNoErr(t, err)
	if len(first.Rows) != 1 || !first.HasMore {
		t.Fatalf("first page = %+v, want 1 row with HasMore", first)
	}
	second, err := s.ReactionAggregatesChangedSince(ctx, []string{chat.ID}, first.NextSince, first.NextID, 1)
	mustNoErr(t, err)
	if len(second.Rows) != 1 || second.Rows[0].MessageID == first.Rows[0].MessageID {
		t.Fatalf("second page = %+v, want the other message", second.Rows)
	}
	last, err := s.ReactionAggregatesChangedSince(ctx, []string{chat.ID}, second.NextSince, second.NextID, 1)
	mustNoErr(t, err)
	if len(last.Rows) != 0 || last.HasMore {
		t.Fatalf("trailing page = %+v, want empty end of history", last)
	}

	empty, err := s.ReactionAggregatesChangedSince(ctx, nil, base, "", 10)
	mustNoErr(t, err)
	if len(empty.Rows) != 0 || empty.HasMore {
		t.Fatalf("empty scope = %+v, want empty page", empty)
	}
}

// seedReadScope builds a group chat (alice+bob) with two messages plus a
// second chat holding a foreign message, and marks m1 read (t1), m2 delivered
// (now) and the foreign message read (t2).
// readScope carries the shared inputs of the focused read-status tests so
// no call site destructures a long tuple (dogsled caps blank identifiers).
type readScope struct {
	s    *Store
	ctx  context.Context
	chat *model.Chat
	msgs []model.Message
	base time.Time
	t1   time.Time
	t2   time.Time
	bob  *model.User
}

func seedReadScope(t *testing.T) readScope {
	t.Helper()
	s := newTestStore(t)
	ctx := context.Background()

	alice := createTestUser(t, s, "alice")
	bob := createTestUser(t, s, "bob")
	var err error
	chat, err := s.CreateGroupChat(ctx, "room", alice.ID, []string{alice.ID, bob.ID}, "")
	mustNoErr(t, err)
	other, err := s.CreateGroupChat(ctx, "other", alice.ID, []string{alice.ID, bob.ID}, "")
	mustNoErr(t, err)

	msgs := seedMessages(t, s, chat.ID, "one", "two")
	foreign := seedMessages(t, s, other.ID, "foreign")

	base := time.Date(2026, time.May, 1, 12, 0, 0, 0, time.UTC)
	t1 := base.Add(time.Second)
	t2 := base.Add(2 * time.Second)
	mustNoErr(t, s.MarkMessagesReadAt(ctx, []string{msgs[0].ID}, bob.ID, t1))
	mustNoErr(t, s.MarkMessagesDelivered(ctx, []string{msgs[1].ID}, bob.ID))
	// A status on a message outside the scope must not leak in.
	mustNoErr(t, s.MarkMessagesReadAt(ctx, []string{foreign[0].ID}, bob.ID, t2))
	return readScope{
		s: s, ctx: ctx, chat: chat, msgs: msgs,
		base: base, t1: t1, t2: t2, bob: bob,
	}
}

// Read statuses page per (message, user) row, scoped to the requesting
// user's chats: both reads and deliveries are reported with their values.
func TestReadStatusesScoped(t *testing.T) {
	fx := seedReadScope(t)
	s, ctx, chat, msgs, base, t1, bob := fx.s, fx.ctx, fx.chat, fx.msgs, fx.base, fx.t1, fx.bob

	page, err := s.ReadStatusesChangedSince(ctx, []string{chat.ID}, base, "", 10)
	mustNoErr(t, err)
	if len(page.Rows) != 2 {
		t.Fatalf("rows = %+v, want the 2 scoped statuses", page.Rows)
	}
	first, second := page.Rows[0], page.Rows[1]
	if first.MessageID != msgs[0].ID {
		t.Fatalf("first row = %+v, want bob on m1", first)
	}
	if first.UserID != bob.ID {
		t.Fatalf("first row = %+v, want bob as reader", first)
	}
	if first.Status != statusRead || !first.ReadAt.Equal(t1) {
		t.Fatalf("first row = %+v, want bob read m1 at t1", first)
	}
	if first.ChatID != chat.ID {
		t.Fatalf("first row chat = %q, want %q", first.ChatID, chat.ID)
	}
	if second.MessageID != msgs[1].ID || second.Status != statusDelivered {
		t.Fatalf("second row = %+v, want bob delivered m2", second)
	}
	if page.HasMore {
		t.Error("HasMore = true for a partial page")
	}
}

// Re-reading moves the row to the new instant: the delta reports it again,
// ahead of older rows.
func TestReadStatusRereadMovesCursor(t *testing.T) {
	fx := seedReadScope(t)
	s, ctx, chat, msgs, t2, bob := fx.s, fx.ctx, fx.chat, fx.msgs, fx.t2, fx.bob

	t3 := time.Date(2026, time.May, 1, 12, 0, 3, 0, time.UTC)
	mustNoErr(t, s.MarkMessagesReadAt(ctx, []string{msgs[0].ID}, bob.ID, t3))
	// t3 (May) still precedes the delivered mark (now), so both rows report
	// with the re-read first.
	moved, err := s.ReadStatusesChangedSince(ctx, []string{chat.ID}, t2, "", 10)
	mustNoErr(t, err)
	if len(moved.Rows) != 2 || moved.Rows[0].MessageID != msgs[0].ID {
		t.Fatalf("rows after re-read = %+v, want [m1 m2]", moved.Rows)
	}
	if !moved.Rows[0].ReadAt.Equal(t3) {
		t.Fatalf("re-read at = %v, want %v", moved.Rows[0].ReadAt, t3)
	}
}

// Keyset paging walks the (read_at, message_id|user_id) cursor to the end
// without repeats, and an empty scope is an empty page rather than an error.
func TestReadStatusesKeysetPagingAndEmptyScope(t *testing.T) {
	fx := seedReadScope(t)
	s, ctx, chat, base := fx.s, fx.ctx, fx.chat, fx.base

	p1, err := s.ReadStatusesChangedSince(ctx, []string{chat.ID}, base, "", 1)
	mustNoErr(t, err)
	if len(p1.Rows) != 1 || !p1.HasMore {
		t.Fatalf("first page = %+v, want 1 row with HasMore", p1)
	}
	p2, err := s.ReadStatusesChangedSince(ctx, []string{chat.ID}, p1.NextSince, p1.NextID, 10)
	mustNoErr(t, err)
	if len(p2.Rows) == 0 {
		t.Fatal("second page is empty, the first row would repeat forever")
	}
	for _, row := range p2.Rows {
		if row.MessageID == p1.Rows[0].MessageID && row.UserID == p1.Rows[0].UserID {
			t.Fatalf("second page repeats the first row: %+v", p2.Rows)
		}
	}
	end, err := s.ReadStatusesChangedSince(ctx, []string{chat.ID}, p2.NextSince, p2.NextID, 10)
	mustNoErr(t, err)
	if len(end.Rows) != 0 || end.HasMore {
		t.Fatalf("trailing page = %+v, want empty end of history", end)
	}

	empty, err := s.ReadStatusesChangedSince(ctx, nil, base, "", 10)
	mustNoErr(t, err)
	if len(empty.Rows) != 0 || empty.HasMore {
		t.Fatalf("empty scope = %+v, want empty page", empty)
	}
}

// parseAggregateInstant accepts the layouts the sqlite driver can render
// for MAX(): RFC3339 storage form, space-separated with zone, and zoneless.
func TestParseAggregateInstantLayouts(t *testing.T) {
	at := time.Date(2026, time.May, 1, 12, 30, 45, 123456789, time.UTC)
	for _, layout := range []string{
		at.Format(time.RFC3339Nano),
		at.Format("2006-01-02 15:04:05.999999999Z07:00"),
		"2026-05-01 12:30:45",
	} {
		got, err := parseAggregateInstant(layout)
		if err != nil {
			t.Fatalf("parseAggregateInstant(%q) error: %v", layout, err)
		}
		if got.Year() != 2026 || got.Month() != time.May || got.Day() != 1 {
			t.Fatalf("parseAggregateInstant(%q) = %v, want 2026-05-01", layout, got)
		}
	}
	if _, err := parseAggregateInstant("not-a-time"); err == nil {
		t.Fatal("parseAggregateInstant(garbage) = nil error, want error")
	}
}

// A same-instant add after a removal loses: ties go to the removal, so the
// aggregate stays removed regardless of arrival order.
func TestReactionSameInstantRemovalWins(t *testing.T) {
	fx := seedReactionScope(t)
	s, ctx := fx.s, fx.ctx

	at := fx.base.Add(10 * time.Second)
	mustNoErr(t, s.RemoveMessageReactionAt(ctx, fx.m1.ID, testBob, "👍", at))
	mustNoErr(t, s.AddMessageReactionAt(ctx, fx.m1.ID, testBob, "👍", at))

	rows, err := s.GetMessageReactionRows(ctx, fx.m1.ID)
	mustNoErr(t, err)
	if len(rows) != 0 {
		t.Fatalf("live rows after same-instant add = %+v, want none (removal wins)", rows)
	}
}

// Pruning removes tombstones past the GC horizon: after that, a fully
// removed aggregate leaves no row, and long-offline clients are expected to
// refetch instead of relying on the delta (see SyncReactionDTO).
func TestReactionPruneDropsOldRemovals(t *testing.T) {
	fx := seedReactionScope(t)
	s, ctx, chat, m1, base, t1 := fx.s, fx.ctx, fx.chat, fx.m1, fx.base, fx.t1

	mustNoErr(t, s.RemoveMessageReactionAt(ctx, m1.ID, testBob, "👍", t1))
	before, err := s.ReactionAggregatesChangedSince(ctx, []string{chat.ID}, base, "", 10)
	mustNoErr(t, err)
	if len(before.Rows) == 0 {
		t.Fatal("rows before prune = none, want the removed aggregate reported")
	}

	deleted, err := s.PruneReactionDeletions(ctx, base.Add(time.Hour))
	mustNoErr(t, err)
	if deleted == 0 {
		t.Fatal("prune deleted 0 tombstones, want the removal tombstone gone")
	}

	after, err := s.ReactionAggregatesChangedSince(ctx, []string{chat.ID}, base, "", 10)
	mustNoErr(t, err)
	for _, row := range after.Rows {
		if row.MessageID == m1.ID {
			t.Fatalf("rows after prune = %+v, want m1 gone past the GC horizon", after.Rows)
		}
	}
}

// The edit delta pages the edited rows by (edited_at, id) and leaves the
// unedited history alone: it is the recovery path for an edit the live relay
// lost.
func TestEditedMessagesSince(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	chat, err := s.CreateChat(ctx, testAlice, testBob, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.AddMessage(ctx, chat.ID, "", testAlice, "alice", "original", "m1", "", nil, false, ""); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.AddMessage(ctx, chat.ID, "", testAlice, "alice", "untouched", "m2", "", nil, false, ""); err != nil {
		t.Fatal(err)
	}

	edited := time.Now().UTC().Add(-time.Minute).Truncate(time.Microsecond)
	if err := s.EditRawMessage(ctx, chat.ID, "m1", "fixed", edited, nil, false, nil, nil); err != nil {
		t.Fatal(err)
	}

	page, err := s.EditedMessagesSince(ctx, []string{chat.ID}, time.Unix(0, 0).UTC(), "", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Rows) != 1 || page.Rows[0].ID != "m1" || page.Rows[0].Text != "fixed" {
		t.Fatalf("edits = %+v, want only the edited message", page.Rows)
	}
	if page.Rows[0].EditedAt == nil || !page.Rows[0].EditedAt.Equal(edited) {
		t.Fatalf("edited_at = %v, want the edit instant %v", page.Rows[0].EditedAt, edited)
	}
	if page.HasMore {
		t.Fatal("a single edit reported more pages")
	}

	// The cursor is (edited_at, id): resuming past the row yields nothing.
	if next, err := s.EditedMessagesSince(ctx, []string{chat.ID}, edited, "m1", 10); err != nil || len(next.Rows) != 0 {
		t.Fatalf("resumed page = %+v, err = %v, want empty", next.Rows, err)
	}
}

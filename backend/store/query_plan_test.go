package store

import (
	"context"
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"gorm.io/gorm"
)

// explainPlan captures the plan of every read statement fn runs, exactly as
// GORM executes it: the same placeholders and the same bound variables. A
// plan explained from the SQL text alone can differ from the one the bound
// statement gets, which makes a text-only check a false witness.
func explainPlan(t *testing.T, s *Store, fn func()) []string {
	t.Helper()

	var lines []string
	var inside atomic.Bool

	collect := func(tx *gorm.DB) {
		if inside.Load() || tx.Statement.SQL.Len() == 0 {
			return
		}

		inside.Store(true)
		defer inside.Store(false)

		rows, err := s.db.Raw("EXPLAIN QUERY PLAN "+tx.Statement.SQL.String(), tx.Statement.Vars...).Rows()
		if err != nil {
			t.Errorf("explain: %v", err)

			return
		}
		defer func() {
			_ = rows.Close()
		}()

		for rows.Next() {
			var id, parent, notUsed int64

			var detail string
			if err := rows.Scan(&id, &parent, &notUsed, &detail); err != nil {
				t.Errorf("explain scan: %v", err)

				return
			}

			lines = append(lines, detail)
		}
	}

	const callback = "test:explain"

	if err := s.db.Callback().Query().After("gorm:query").Register(callback, collect); err != nil {
		t.Fatal(err)
	}
	if err := s.db.Callback().Row().After("gorm:row").Register(callback, collect); err != nil {
		t.Fatal(err)
	}

	defer func() {
		_ = s.db.Callback().Query().Remove(callback)
		_ = s.db.Callback().Row().Remove(callback)
	}()

	fn()

	if len(lines) == 0 {
		t.Fatal("no read statement was captured")
	}

	return lines
}

// joinedPlan renders the captured details for a failure message.
func joinedPlan(lines []string) string {
	return strings.Join(lines, "; ")
}

// planUsesIndex reports whether the plan reads table through index.
func planUsesIndex(lines []string, table, index string) bool {
	for _, line := range lines {
		if strings.Contains(line, "USING INDEX "+index) || strings.Contains(line, "USING COVERING INDEX "+index) {
			// Make sure the line is about the expected table.
			if strings.Contains(line, table+" ") || strings.Contains(line, table+"(") || strings.Contains(line, "("+table+" ") {
				return true
			}
		}
	}

	return false
}

// statRows reports how many planner-statistics tables the database has.
func statRows(t *testing.T, s *Store) int64 {
	t.Helper()

	var count int64
	if err := s.db.Raw("SELECT count(*) FROM sqlite_master WHERE name IN ('sqlite_stat1', 'sqlite_stat4')").
		Scan(&count).Error; err != nil {
		t.Fatal(err)
	}

	return count
}

// The message delta must be read in the order of the cursor. Read
// chat-first, a page gathers and sorts every remaining row of the chats
// (340ms instead of about 1ms on 300k messages), so the index is named in
// the statement and this test is the guard against dropping the hint.
//
// Both statistics states are covered: a fresh database has no sqlite_stat1,
// and the planner without statistics is exactly the configuration that
// picked the wrong index in the benchmark.
func TestMessageDeltaReadsThroughTheCursorIndex(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	chat, err := s.CreateChat(ctx, testAlice, testBob, "")
	if err != nil {
		t.Fatal(err)
	}

	if _, _, err := s.AddMessage(ctx, chat.ID, "", testAlice, "alice", "hi", "m1", "", nil, false, ""); err != nil {
		t.Fatal(err)
	}

	thread, err := s.CreateThread(ctx, chat.ID, "m1", "hi", "alice")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.AddMessage(ctx, chat.ID, thread.ID, testAlice, "alice", "in thread", "m2", "", nil, false, ""); err != nil {
		t.Fatal(err)
	}

	epoch := time.Unix(0, 0).UTC()

	check := func(stage string) {
		t.Helper()

		for _, delta := range []struct {
			name string
			run  func()
		}{
			{"chat", func() {
				if _, err := s.MessagesChangedSince(ctx, []string{chat.ID}, epoch, "", 10); err != nil {
					t.Errorf("MessagesChangedSince: %v", err)
				}
			}},
			{"thread", func() {
				if _, err := s.ThreadMessagesChangedSince(ctx, []string{chat.ID}, epoch, "", 10); err != nil {
					t.Errorf("ThreadMessagesChangedSince: %v", err)
				}
			}},
		} {
			plan := explainPlan(t, s, delta.run)
			if !planUsesIndex(plan, "messages", "idx_messages_updated") {
				t.Errorf("%s delta (%s) does not read through idx_messages_updated: %s", delta.name, stage, joinedPlan(plan))
			}
		}
	}

	if got := statRows(t, s); got != 0 {
		t.Fatalf("the database already carries planner statistics: %d", got)
	}
	check("no statistics")

	if err := s.db.Exec("ANALYZE").Error; err != nil {
		t.Fatal(err)
	}
	check("after ANALYZE")
}

// LastMessagesByChats must stay a per-chat descent down the creation index:
// a window function over all messages of the page was 420ms against 0.4ms on
// the same data.
func TestLastMessagesReadPerChat(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	chat, err := s.CreateChat(ctx, testAlice, testBob, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.AddMessage(ctx, chat.ID, "", testAlice, "alice", "hi", "m1", "", nil, false, ""); err != nil {
		t.Fatal(err)
	}

	plan := explainPlan(t, s, func() {
		if _, err := s.LastMessagesByChats(ctx, []string{chat.ID}); err != nil {
			t.Errorf("LastMessagesByChats: %v", err)
		}
	})

	if !planUsesIndex(plan, "messages", "idx_messages_chat_created") {
		t.Errorf("LastMessagesByChats does not read through idx_messages_chat_created: %s", joinedPlan(plan))
	}
	if strings.Contains(joinedPlan(plan), "TEMP B-TREE") {
		t.Errorf("LastMessagesByChats sorts the page instead of using the index order: %s", joinedPlan(plan))
	}
}

// TestInitDBCreatesTheIndexesTheStoreReliesOn is the schema-parity guard: the
// queries name these indexes, so a migration that stops creating one turns
// every such query into "no such index" at runtime. The test database is the
// production schema (built by the migrations), which is what makes the check
// meaningful at all.
func TestInitDBCreatesTheIndexesTheStoreReliesOn(t *testing.T) {
	s := newTestStore(t)

	for _, index := range []string{
		"idx_messages_updated",
		"idx_messages_edited",
		"idx_messages_chat_created",
		"idx_messages_thread_created",
		"idx_chat_members_user",
		"idx_chat_members_chat",
		"idx_threads_chat_parent",
		"idx_message_files_message",
		"idx_message_read_statuses_read_time",
		"idx_deleted_messages_chat_time",
		"idx_deleted_chats_user_time",
		"idx_chats_remote_server",
		"idx_federation_ops_peer_created",
		"idx_federation_ops_next_attempt",
		"idx_group_calls_active_chat",
		"idx_sessions_prev_token_hash",
		"idx_sessions_user_device",
	} {
		var count int64
		if err := s.db.Raw("SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = ?", index).
			Scan(&count).Error; err != nil {
			t.Fatal(err)
		}
		if count != 1 {
			t.Errorf("index %s is missing from the migrated schema", index)
		}
	}

	// The duplicates migration 00014 drops must not come back through a model
	// tag: two indexes on the same prefix only cost writes.
	for _, index := range []string{
		"idx_messages_chat_id",
		"idx_messages_chat_updated",
		"idx_threads_chat_id",
		"idx_federation_ops_remote_server",
		"idx_federation_ops_next_attempt_at",
	} {
		var count int64
		if err := s.db.Raw("SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = ?", index).
			Scan(&count).Error; err != nil {
			t.Fatal(err)
		}
		if count != 0 {
			t.Errorf("redundant index %s is still in the migrated schema", index)
		}
	}
}

// The token lookup is two indexed statements: the current token through its
// unique index, the rotated one through idx_sessions_prev_token_hash. Spelled
// as one OR without the second index it scanned the whole table.
func TestSessionLookupUsesTokenIndexes(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	user, err := s.CreateUser(ctx, "alice@test.local", "alice", "test", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	_, token, err := s.CreateSession(ctx, user.ID, "device-1", "Device", "test", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	current := explainPlan(t, s, func() {
		if _, _, err := s.GetSessionByTokenE(ctx, token); err != nil {
			t.Errorf("current token: %v", err)
		}
	})
	if !planUsesIndex(current, "sessions", "idx_sessions_token_hash") {
		t.Errorf("the current token does not use its index: %s", joinedPlan(current))
	}

	unknown := explainPlan(t, s, func() {
		if _, _, err := s.GetSessionByTokenE(ctx, "no-such-token"); !errors.Is(err, ErrSessionNotFound) {
			t.Errorf("unknown token: %v", err)
		}
	})
	if !planUsesIndex(unknown, "sessions", "idx_sessions_prev_token_hash") {
		t.Errorf("the rotated-token fallback does not use its index: %s", joinedPlan(unknown))
	}
}

// The edit delta reads the partial index: a scan of each shared chat's whole
// history would make the edit recovery too expensive to run every tick.
func TestEditDeltaReadsThroughTheEditedIndex(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	chat, err := s.CreateChat(ctx, testAlice, testBob, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.AddMessage(ctx, chat.ID, "", testAlice, "alice", "original", "m1", "", nil, false, ""); err != nil {
		t.Fatal(err)
	}
	if err := s.EditRawMessage(ctx, chat.ID, "m1", "fixed", time.Now().UTC(), nil, false, nil, nil); err != nil {
		t.Fatal(err)
	}

	epoch := time.Unix(0, 0).UTC()

	check := func(stage string) {
		t.Helper()

		plan := explainPlan(t, s, func() {
			if _, err := s.EditedMessagesSince(ctx, []string{chat.ID}, epoch, "", 10); err != nil {
				t.Errorf("EditedMessagesSince: %v", err)
			}
		})
		if !planUsesIndex(plan, "messages", "idx_messages_edited") {
			t.Errorf("the edit delta (%s) does not read through idx_messages_edited: %s", stage, joinedPlan(plan))
		}
	}

	check("no statistics")
	if err := s.db.Exec("ANALYZE").Error; err != nil {
		t.Fatal(err)
	}
	check("after ANALYZE")
}

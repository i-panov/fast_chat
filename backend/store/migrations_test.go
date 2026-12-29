package store

import (
	"context"
	"database/sql"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"github.com/pressly/goose/v3"
	"gorm.io/gorm"

	"fast_chat/model"
	"fast_chat/store/migrations"
)

// newLegacyTestStore builds a database the way InitDB did before the goose
// migrations: AutoMigrate only, without the version table and without the
// secondary indexes. It is the starting point of the upgrade-path tests; every
// other test gets the real schema through newTestStore.
func newLegacyTestStore(t *testing.T) *Store {
	t.Helper()

	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}

	if err := db.AutoMigrate(&model.User{}, &model.Session{}, &model.Chat{}, &ChatMember{}, &model.Message{}, &model.GroupCall{}, &model.GroupCallKey{}, &model.MessageReaction{}, &model.ReactionDeletion{}, &model.ChatPin{}, &model.PinnedChat{}, &model.UserBlock{}, &model.UserDevice{}, &model.Thread{}, &model.File{}, &model.MessageFile{}, &model.DeletedMessage{}, &model.DeletedChat{}, &model.MessageReadStatus{}, &model.PushSubscription{}, &model.FederationOp{}, &model.FederationCursor{}, &model.Bot{}, &model.BotChat{}, &model.BotUpdate{}, &model.BotCallbackQuery{}, &model.BotFatherState{}, &model.AdminAuditLog{}, &model.ChannelHandleReservation{}); err != nil {
		t.Fatal(err)
	}
	if err := migrations.CreateBaselineGroupCallIndexes(db); err != nil {
		t.Fatal(err)
	}

	return New(db)
}

func TestMigrateLegacyUserColumns(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	user, err := s.CreateUser(ctx, "legacy@test.local", "legacy", "test", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.DB().Where("user_id = ?", user.ID).Delete(&model.Session{}).Error; err != nil {
		t.Fatal(err)
	}

	// Recreate the pre-sessions shape on top of the current schema.
	if err := s.DB().Exec("ALTER TABLE users ADD COLUMN token text NOT NULL DEFAULT ''").Error; err != nil {
		t.Fatal(err)
	}
	if err := s.DB().Exec("ALTER TABLE users ADD COLUMN token_expires_at datetime").Error; err != nil {
		t.Fatal(err)
	}
	expiry := time.Now().UTC().Add(time.Hour)
	if err := s.DB().Exec("UPDATE users SET token = ?, token_expires_at = ? WHERE id = ?", hashToken("legacy-token"), expiry, user.ID).Error; err != nil {
		t.Fatal(err)
	}

	if err := migrations.MigrateLegacyUserColumns(s.DB()); err != nil {
		t.Fatal(err)
	}
	if s.DB().Migrator().HasColumn(&model.User{}, "token") {
		t.Fatal("legacy token column was not dropped")
	}
	if _, gotUser, ok := s.GetSessionByToken(ctx, "legacy-token"); !ok || gotUser.ID != user.ID {
		t.Fatal("legacy token did not migrate to a session")
	}
}

// gooseAppliedTables mirrors the AutoMigrate list that used to live in
// InitDB and now lives in migration 00002. Every entry must exist after the
// versioned entry point runs.
var gooseAppliedTables = []any{
	&model.User{},
	&model.Session{},
	&model.Chat{},
	&ChatMember{},
	&model.Message{},
	&model.GroupCall{},
	&model.GroupCallKey{},
	&model.MessageReaction{},
	&model.ReactionDeletion{},
	&model.ChatPin{},
	&model.PinnedChat{},
	&model.UserBlock{},
	&model.UserDevice{},
	&model.Thread{},
	&model.File{},
	&model.MessageFile{},
	&model.DeletedMessage{},
	&model.DeletedChat{},
	&model.MessageReadStatus{},
	&model.PushSubscription{},
	&model.FederationOp{},
	&model.FederationCursor{},
	&model.Bot{},
	&model.BotChat{},
	&model.BotUpdate{},
	&model.BotCallbackQuery{},
	&model.BotFatherState{},
	&model.AdminAuditLog{},
	&model.ChannelHandleReservation{},
	&model.FederationPolicy{},
	&model.ServerSettings{},
}

// TestGooseMigrationsApplyFreshAndIdempotent runs the versioned entry point
// on a fresh database: the goose version must reach the latest migration,
// every table from the old AutoMigrate list must exist, and a second run must
// be a no-op (same version, no error).
func TestGooseMigrationsApplyFreshAndIdempotent(t *testing.T) {
	dsn := filepath.Join(t.TempDir(), "test.db")

	db, err := InitDB(t.Context(), dsn)
	if err != nil {
		t.Fatalf("InitDB: %v", err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatalf("db.DB: %v", err)
	}

	version := func() int64 {
		p, err := goose.NewProvider(goose.DialectSQLite3, sqlDB, nil)
		if err != nil {
			t.Fatalf("NewProvider: %v", err)
		}
		v, err := p.GetDBVersion(context.Background())
		if err != nil {
			t.Fatalf("GetDBVersion: %v", err)
		}
		return v
	}

	if got := version(); got != migrations.LatestVersion {
		t.Fatalf("goose version = %d, want latest %d", got, migrations.LatestVersion)
	}

	for _, table := range gooseAppliedTables {
		if !db.Migrator().HasTable(table) {
			t.Fatalf("table for %T does not exist after migrations", table)
		}
	}

	var gooseTable int64
	if err := sqlDB.QueryRowContext(context.Background(),
		"SELECT count(*) FROM sqlite_master WHERE type='table' AND name='goose_db_version'",
	).Scan(&gooseTable); err != nil || gooseTable != 1 {
		t.Fatalf("goose version table missing: count=%d err=%v", gooseTable, err)
	}

	// Second boot on the same file: one-shot migrations must not run again.
	db2, err := InitDB(t.Context(), dsn)
	if err != nil {
		t.Fatalf("second InitDB: %v", err)
	}
	sqlDB2, err := db2.DB()
	if err != nil {
		t.Fatalf("db2.DB: %v", err)
	}
	p2, err := goose.NewProvider(goose.DialectSQLite3, sqlDB2, nil)
	if err != nil {
		t.Fatalf("NewProvider: %v", err)
	}
	v2, err := p2.GetDBVersion(context.Background())
	if err != nil {
		t.Fatalf("GetDBVersion after second boot: %v", err)
	}
	if v2 != migrations.LatestVersion {
		t.Fatalf("goose version after second boot = %d, want %d (no-op)", v2, migrations.LatestVersion)
	}
}

// legacyUpgradeFixture is the seeded pre-goose database rewound into the
// legacy shapes the one-shot migrations were written for.
type legacyUpgradeFixture struct {
	chatID      string
	threadID    string
	threadMsgID string
	victimID    string
	legacyAt    time.Time
	legacyID    string
}

// seedLegacyUpgradeDB builds a modern database with the test harness and
// rewinds it: nick-era users, token-era users, a pre-UTC timestamp and an
// overloaded thread chat_id.
func seedLegacyUpgradeDB(t *testing.T, s *Store) legacyUpgradeFixture {
	t.Helper()

	ctx := context.Background()

	exec := func(query string, args ...any) {
		t.Helper()
		if err := s.DB().Exec(query, args...).Error; err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}

	var fix legacyUpgradeFixture

	createTestUser(t, s, "alice")
	createTestUser(t, s, "bob")
	legacyUser, err := s.CreateUser(ctx, "legacy@test.local", "legacy", "test", time.Hour)
	if err != nil {
		t.Fatalf("CreateUser legacy: %v", err)
	}
	fix.legacyID = legacyUser.ID
	// The token backfill skips users that already hold a session: drop the
	// modern one so the legacy mirror is the only credential left.
	if err := s.DB().Where("user_id = ?", legacyUser.ID).Delete(&model.Session{}).Error; err != nil {
		t.Fatalf("delete legacy sessions: %v", err)
	}

	chat, err := s.CreateChat(ctx, testAlice, testBob, "")
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	fix.chatID = chat.ID
	parent, _, err := s.AddMessage(ctx, chat.ID, "", testAlice, "alice", "parent", "", "", nil, false, "")
	if err != nil {
		t.Fatalf("AddMessage parent: %v", err)
	}
	victim, _, err := s.AddMessage(ctx, chat.ID, "", testAlice, "alice", "hello", "", "", nil, false, "")
	if err != nil {
		t.Fatalf("AddMessage victim: %v", err)
	}
	fix.victimID = victim.ID
	thread, err := s.CreateThread(ctx, chat.ID, parent.ID, parent.Text, parent.FromNick)
	if err != nil {
		t.Fatalf("CreateThread: %v", err)
	}
	fix.threadID = thread.ID
	threadMsg, _, err := s.AddMessage(ctx, chat.ID, thread.ID, testBob, "bob", "reply", "", "", nil, false, "")
	if err != nil {
		t.Fatalf("AddMessage thread: %v", err)
	}
	fix.threadMsgID = threadMsg.ID

	// Rewind to the nick era: username goes back to nick, with one renamed
	// value so the test proves a copy, not a trivial pass-through.
	exec("ALTER TABLE users RENAME COLUMN username TO nick")
	exec("UPDATE users SET nick = 'alice_legacy' WHERE id = ?", testAlice)

	// Rewind to the token era: the session mirror columns come back.
	exec("ALTER TABLE users ADD COLUMN token text NOT NULL DEFAULT ''")
	exec("ALTER TABLE users ADD COLUMN token_expires_at datetime")
	exec("UPDATE users SET token_expires_at = ?", time.Now().UTC().Add(time.Hour))
	exec("UPDATE users SET token = ? WHERE id = ?", "legacy-token", legacyUser.ID)

	// Rewind to the pre-UTC era: a message stamped in a western zone.
	fix.legacyAt = time.Date(2026, 10, 2, 9, 30, 0, 0, time.FixedZone("EDT", -4*60*60))
	legacyText := fix.legacyAt.Format("2006-01-02 15:04:05.999999999-07:00")
	exec("UPDATE messages SET created_at = ?, updated_at = ? WHERE id = ?",
		legacyText, legacyText, victim.ID)

	// Rewind to the overloaded chat_id era: a thread message addressed by
	// its thread id, invisible to every chat-scoped query.
	exec("UPDATE messages SET chat_id = ?, thread_id = '' WHERE id = ?", thread.ID, threadMsg.ID)

	return fix
}

// assertLegacyUpgradeSemantics requires the rewrite semantics of the one-shot
// migrations on top of a seeded legacy database: nick copied to username,
// plaintext token became a session, timestamps are UTC text with the instant
// preserved, and the thread message names the real chat again.
func assertLegacyUpgradeSemantics(t *testing.T, s *Store, sqlDB *sql.DB, fix *legacyUpgradeFixture) {
	t.Helper()

	ctx := context.Background()

	// nick -> username was copied, not dropped: the renamed value survives,
	// untouched users keep theirs, and the legacy columns are gone.
	var aliceUsername string
	if err := sqlDB.QueryRowContext(ctx,
		"SELECT username FROM users WHERE id = ?", testAlice).Scan(&aliceUsername); err != nil {
		t.Fatalf("read alice username: %v", err)
	}
	if aliceUsername != "alice_legacy" {
		t.Fatalf("alice username = %q, want the nick value %q", aliceUsername, "alice_legacy")
	}
	var bobUsername string
	if err := sqlDB.QueryRowContext(ctx,
		"SELECT username FROM users WHERE id = ?", testBob).Scan(&bobUsername); err != nil {
		t.Fatalf("read bob username: %v", err)
	}
	if bobUsername != "bob" {
		t.Fatalf("bob username = %q, want %q", bobUsername, "bob")
	}
	for _, column := range []string{"nick", "token", "token_expires_at"} {
		if s.DB().Migrator().HasColumn(&model.User{}, column) {
			t.Fatalf("legacy users.%s column survived the migration", column)
		}
	}

	// The plaintext legacy token became a hashed session: login works.
	if _, gotUser, ok := s.GetSessionByToken(ctx, "legacy-token"); !ok || gotUser.ID != fix.legacyID {
		t.Fatal("legacy token did not migrate to a session")
	}

	// The western-zone stamp is UTC text now, with the instant preserved.
	var createdText, updatedText string
	if err := sqlDB.QueryRowContext(ctx,
		"SELECT CAST(created_at AS TEXT), CAST(updated_at AS TEXT) FROM messages WHERE id = ?",
		fix.victimID).Scan(&createdText, &updatedText); err != nil {
		t.Fatalf("read victim timestamps: %v", err)
	}
	for name, text := range map[string]string{"created_at": createdText, "updated_at": updatedText} {
		if !strings.HasSuffix(text, "+00:00") {
			t.Fatalf("victim %s = %q, want UTC text", name, text)
		}
	}
	var createdAt time.Time
	if err := sqlDB.QueryRowContext(ctx,
		"SELECT created_at FROM messages WHERE id = ?", fix.victimID).Scan(&createdAt); err != nil {
		t.Fatalf("read victim created_at: %v", err)
	}
	if !createdAt.Equal(fix.legacyAt) {
		t.Fatalf("victim created_at = %s, want instant %s", createdAt.Format(time.RFC3339), fix.legacyAt.Format(time.RFC3339))
	}

	// The thread message names the real chat again, with the thread split out.
	var gotChatID, gotThreadID string
	if err := sqlDB.QueryRowContext(ctx,
		"SELECT chat_id, thread_id FROM messages WHERE id = ?", fix.threadMsgID).Scan(&gotChatID, &gotThreadID); err != nil {
		t.Fatalf("read thread message addrs: %v", err)
	}
	if gotChatID != fix.chatID || gotThreadID != fix.threadID {
		t.Fatalf("thread message = (%s, %s), want (%s, %s)", gotChatID, gotThreadID, fix.chatID, fix.threadID)
	}
	if _, err := s.GetMessage(ctx, fix.chatID, fix.threadMsgID); err != nil {
		t.Fatalf("thread message not visible chat-scoped after migration: %v", err)
	}
}

// TestGooseMigrationsUpgradePathKeepsRows runs the versioned entry point over
// a legacy-shaped database and requires both row survival and the rewrite
// semantics — not just counts.
func TestGooseMigrationsUpgradePathKeepsRows(t *testing.T) {
	s := newLegacyTestStore(t)
	sqlDB, err := s.DB().DB()
	if err != nil {
		t.Fatalf("db.DB: %v", err)
	}
	// The harness uses :memory:, which is private to each pooled connection.
	// Pin the pool so seeding, migrating and counting see the same database.
	sqlDB.SetMaxOpenConns(1)

	ctx := context.Background()
	fix := seedLegacyUpgradeDB(t, s)

	var messagesBefore, usersBefore int64
	if err := s.DB().Model(&model.Message{}).Count(&messagesBefore).Error; err != nil {
		t.Fatalf("count messages before: %v", err)
	}
	if err := s.DB().Model(&model.User{}).Count(&usersBefore).Error; err != nil {
		t.Fatalf("count users before: %v", err)
	}

	if err := migrations.Apply(ctx, sqlDB); err != nil {
		t.Fatalf("migrations.Apply: %v", err)
	}

	var messagesAfter, usersAfter int64
	if err := s.DB().Model(&model.Message{}).Count(&messagesAfter).Error; err != nil {
		t.Fatalf("count messages after: %v", err)
	}
	if err := s.DB().Model(&model.User{}).Count(&usersAfter).Error; err != nil {
		t.Fatalf("count users after: %v", err)
	}
	if messagesAfter != messagesBefore {
		t.Fatalf("messages before=%d after=%d: rows lost", messagesBefore, messagesAfter)
	}
	if usersAfter != usersBefore {
		t.Fatalf("users before=%d after=%d: rows lost", usersBefore, usersAfter)
	}

	assertLegacyUpgradeSemantics(t, s, sqlDB, &fix)

	p, err := goose.NewProvider(goose.DialectSQLite3, sqlDB, nil)
	if err != nil {
		t.Fatalf("NewProvider: %v", err)
	}
	v, err := p.GetDBVersion(ctx)
	if err != nil {
		t.Fatalf("GetDBVersion: %v", err)
	}
	if v != migrations.LatestVersion {
		t.Fatalf("goose version after upgrade = %d, want latest %d", v, migrations.LatestVersion)
	}
}

// TestGooseMigrationFilesMatchLatestVersion guards the file-to-version
// wiring: the migrations directory must hold exactly LatestVersion numbered
// files, with versions 1..LatestVersion and no gaps. (That every file
// actually registers is covered by TestGooseMigrationsApplyFreshAndIdempotent
// asserting the post-Up version.) A deliberate sqlite_master golden snapshot
// was skipped: the fresh test already asserts every table from the baseline
// list, which is the same coverage without a brittle SQL-text golden.
func TestGooseMigrationFilesMatchLatestVersion(t *testing.T) {
	matches, err := filepath.Glob("migrations/000*.go")
	if err != nil {
		t.Fatalf("glob migration files: %v", err)
	}
	if len(matches) != migrations.LatestVersion {
		t.Fatalf("migration files = %d, want LatestVersion %d: %v", len(matches), migrations.LatestVersion, matches)
	}
	seen := make(map[int]bool, len(matches))
	for _, m := range matches {
		base := strings.TrimSuffix(filepath.Base(m), ".go")
		if len(base) < 5 {
			t.Fatalf("migration file without numeric prefix: %s", m)
		}
		n, err := strconv.Atoi(base[:5])
		if err != nil {
			t.Fatalf("migration file without numeric prefix %s: %v", m, err)
		}
		seen[n] = true
	}
	for v := 1; v <= migrations.LatestVersion; v++ {
		if !seen[v] {
			t.Fatalf("no migration file for version %d (files: %v)", v, matches)
		}
	}
}

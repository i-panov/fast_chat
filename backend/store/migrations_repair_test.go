package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/pressly/goose/v3"

	"fast_chat/model"
	"fast_chat/store/migrations"
)

func columnNotNull(t *testing.T, sqlDB *sql.DB, table, column string) (bool, string) {
	t.Helper()
	rows, err := sqlDB.QueryContext(context.Background(), "PRAGMA table_info("+table+")")
	if err != nil {
		t.Fatalf("table_info %s: %v", table, err)
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, typ string
		var notNull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &typ, &notNull, &dflt, &pk); err != nil {
			t.Fatalf("scan table_info %s: %v", table, err)
		}
		if name == column {
			return notNull == 1, dflt.String
		}
	}
	t.Fatalf("column %s.%s not found", table, column)
	return false, ""
}

func tableIndexes(t *testing.T, sqlDB *sql.DB, table string) []string {
	t.Helper()
	rows, err := sqlDB.QueryContext(context.Background(),
		"SELECT name FROM sqlite_master WHERE type='index' AND tbl_name=? AND name NOT LIKE 'sqlite_autoindex%'",
		table)
	if err != nil {
		t.Fatalf("indexes %s: %v", table, err)
	}
	defer rows.Close()
	var names []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatalf("scan index: %v", err)
		}
		names = append(names, name)
	}
	slices.Sort(names)
	return names
}

// TestMigration31RestoresBrokenMessagesAndChatsSchema reproduces the state
// migrations 00026/00027 left in production: tables rebuilt by gorm
// AutoMigrate with custom indexes missing and NOT NULL constraints relaxed.
// Migration 00031 must restore the schema without losing rows or values.
//
//nolint:gocognit,gocyclo,maintidx,dupword // the degraded DDL mirrors the production breakage
func TestMigration31RestoresBrokenMessagesAndChatsSchema(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "test.db")
	db, err := InitDB(ctx, dbPath)
	if err != nil {
		t.Fatalf("InitDB: %v", err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatalf("db.DB: %v", err)
	}
	s := New(db)

	alice := createTestUser(t, s, "alice")
	bob := createTestUser(t, s, "bob")
	chat, err := s.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	first, _, err := s.AddMessage(ctx, chat.ID, "", alice.ID, "alice", "kept", "", "", nil, false, "")
	if err != nil {
		t.Fatalf("AddMessage first: %v", err)
	}
	if err := s.SetMessageMentions(ctx, first.ID, []string{bob.ID}); err != nil {
		t.Fatalf("SetMessageMentions: %v", err)
	}
	second, _, err := s.AddMessage(ctx, chat.ID, "", alice.ID, "alice", "nulled", "", "", nil, false, "")
	if err != nil {
		t.Fatalf("AddMessage second: %v", err)
	}
	if _, err := sqlDB.ExecContext(ctx, "UPDATE chats SET description = 'desc', username = 'kanal' WHERE id = ?", chat.ID); err != nil {
		t.Fatalf("seed chat fields: %v", err)
	}

	// Rewind to the post-00027 broken schema: nullable mentions/chat columns,
	// only the gorm-tagged indexes left, and goose at version 30.
	degrade := []string{
		`CREATE TABLE messages_broken (
			id text, chat_id text NOT NULL, thread_id text, from_id text NOT NULL,
			from_nick text NOT NULL, text text NOT NULL,
			encrypted numeric NOT NULL DEFAULT false,
			encrypted_payload text NOT NULL DEFAULT '',
			created_at datetime NOT NULL, updated_at datetime NOT NULL,
			edited_at datetime, reply_to text, location text, reply_markup text,
			kind text NOT NULL DEFAULT 'text', call_id text,
			view_count INTEGER NOT NULL DEFAULT 0, mentions text,
			secret_expires_at datetime, PRIMARY KEY (id))`,
		`INSERT INTO messages_broken SELECT id, chat_id, thread_id, from_id, from_nick,
			text, encrypted, encrypted_payload, created_at, updated_at, edited_at,
			reply_to, location, reply_markup, kind, call_id, view_count, mentions,
			secret_expires_at FROM messages`,
		`DROP TABLE messages`,
		`ALTER TABLE messages_broken RENAME TO messages`,
		`CREATE INDEX idx_messages_call_id ON messages(call_id)`,
		`CREATE INDEX idx_messages_secret_expires_at ON messages(secret_expires_at)`,
		`UPDATE messages SET mentions = NULL WHERE id = ?`,
		`CREATE TABLE chats_broken (
			id text, type text DEFAULT 'private', name text DEFAULT '',
			owner_id text DEFAULT '', avatar_file_id text DEFAULT '',
			created_at datetime NOT NULL, remote_server text DEFAULT '',
			bot_id text DEFAULT '', bot_encryption_mode text DEFAULT '',
			description text DEFAULT '', encryption_mode text DEFAULT '',
			username text DEFAULT '', key_rotation_required numeric NOT NULL DEFAULT false,
			PRIMARY KEY (id))`,
		`INSERT INTO chats_broken SELECT id, type, name, owner_id, avatar_file_id,
			created_at, remote_server, bot_id, bot_encryption_mode, description,
			encryption_mode, username, key_rotation_required FROM chats`,
		`DROP TABLE chats`,
		`ALTER TABLE chats_broken RENAME TO chats`,
		`CREATE INDEX idx_chats_type ON chats(type)`,
		`CREATE INDEX idx_chats_bot_id ON chats(bot_id)`,
	}
	for _, statement := range degrade {
		var execErr error
		if statement == degrade[6] {
			_, execErr = sqlDB.ExecContext(ctx, statement, second.ID)
		} else {
			_, execErr = sqlDB.ExecContext(ctx, statement)
		}
		if execErr != nil {
			t.Fatalf("degrade %q: %v", statement, execErr)
		}
	}
	if _, err := sqlDB.ExecContext(ctx, "DELETE FROM goose_db_version WHERE version_id > 30"); err != nil {
		t.Fatalf("rewind goose version: %v", err)
	}

	if err := migrations.Apply(ctx, sqlDB); err != nil {
		t.Fatalf("migrations.Apply: %v", err)
	}
	p, err := goose.NewProvider(goose.DialectSQLite3, sqlDB, nil)
	if err != nil {
		t.Fatalf("goose provider: %v", err)
	}
	if version, err := p.GetDBVersion(ctx); err != nil || version != migrations.LatestVersion {
		t.Fatalf("goose version = %d, err=%v, want %d", version, err, migrations.LatestVersion)
	}

	// Rows and values survive the repair, with NULL mentions backfilled.
	var text, firstMentionsJSON string
	if err := sqlDB.QueryRowContext(ctx,
		"SELECT text, mentions FROM messages WHERE id = ?", first.ID).Scan(&text, &firstMentionsJSON); err != nil {
		t.Fatalf("read first message: %v", err)
	}
	var firstMentions []string
	if err := json.Unmarshal([]byte(firstMentionsJSON), &firstMentions); err != nil {
		t.Fatalf("decode first mentions %q: %v", firstMentionsJSON, err)
	}
	if text != "kept" || !slices.Equal(firstMentions, []string{bob.ID}) {
		t.Fatalf("first message = %q %v, want kept [%s]", text, firstMentions, bob.ID)
	}
	var secondMentions string
	if err := sqlDB.QueryRowContext(ctx,
		"SELECT mentions FROM messages WHERE id = ?", second.ID).Scan(&secondMentions); err != nil {
		t.Fatalf("read second message: %v", err)
	}
	if secondMentions != "[]" {
		t.Fatalf("second message mentions = %q, want []", secondMentions)
	}
	var username, description string
	if err := sqlDB.QueryRowContext(ctx,
		"SELECT username, description FROM chats WHERE id = ?", chat.ID).Scan(&username, &description); err != nil {
		t.Fatalf("read chat: %v", err)
	}
	if username != "kanal" || description != "desc" {
		t.Fatalf("chat values = %q/%q, want kanal/desc", username, description)
	}

	// Constraints are back: mentions rejects NULL and carries its default,
	// and the chat channel columns are NOT NULL again.
	for _, column := range []struct{ table, name string }{
		{"messages", "mentions"},
		{"chats", "description"},
		{"chats", "encryption_mode"},
		{"chats", "username"},
	} {
		notNull, dflt := columnNotNull(t, sqlDB, column.table, column.name)
		if !notNull {
			t.Fatalf("%s.%s is nullable after migration", column.table, column.name)
		}
		if column.table == "messages" && dflt != "'[]'" {
			t.Fatalf("messages.mentions default = %q, want '[]'", dflt)
		}
	}
	if _, err := sqlDB.ExecContext(ctx, "UPDATE messages SET mentions = NULL WHERE id = ?", first.ID); err == nil {
		t.Fatal("updating mentions to NULL succeeded, want NOT NULL violation")
	}

	// All custom and model indexes are present again.
	wantMessageIndexes := []string{
		"idx_messages_call_id",
		"idx_messages_chat_created",
		"idx_messages_edited",
		"idx_messages_secret_expires_at",
		"idx_messages_thread_created",
		"idx_messages_updated",
	}
	if got := tableIndexes(t, sqlDB, "messages"); !slices.Equal(got, wantMessageIndexes) {
		t.Fatalf("messages indexes = %v, want %v", got, wantMessageIndexes)
	}
	wantChatIndexes := []string{
		"idx_chats_bot_id",
		"idx_chats_remote_server",
		"idx_chats_type",
		"idx_chats_username",
	}
	if got := tableIndexes(t, sqlDB, "chats"); !slices.Equal(got, wantChatIndexes) {
		t.Fatalf("chats indexes = %v, want %v", got, wantChatIndexes)
	}

	// Sending a message without mentions still works against the restored
	// NOT NULL column and stores "[]".
	repaired := New(db)
	sent, _, err := repaired.AddMessage(ctx, chat.ID, "", alice.ID, "alice", "after repair", "", "", nil, false, "")
	if err != nil {
		t.Fatalf("AddMessage after repair: %v", err)
	}
	var storedMentions string
	if err := sqlDB.QueryRowContext(ctx,
		"SELECT mentions FROM messages WHERE id = ?", sent.ID).Scan(&storedMentions); err != nil {
		t.Fatalf("read sent message: %v", err)
	}
	if storedMentions != "[]" {
		t.Fatalf("sent message mentions = %q, want []", storedMentions)
	}

	// Raw GORM insert with nil mentions (the path that broke on 26.12) is safe too.
	raw := &model.Message{
		ID: "raw-1", ChatID: chat.ID, FromID: alice.ID, FromNick: "alice", Text: "raw",
		CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
	}
	if err := repaired.DB().Create(raw).Error; err != nil {
		t.Fatalf("raw create with nil mentions: %v", err)
	}
	if err := sqlDB.QueryRowContext(ctx,
		"SELECT mentions FROM messages WHERE id = ?", raw.ID).Scan(&storedMentions); err != nil {
		t.Fatalf("read raw message: %v", err)
	}
	if storedMentions != "[]" {
		t.Fatalf("raw message mentions = %q, want []", storedMentions)
	}

	// The restored partial unique index enforces channel handle uniqueness.
	carol := createTestUser(t, repaired, "carol")
	secondChat, err := repaired.CreateChat(ctx, alice.ID, carol.ID, "")
	if err != nil {
		t.Fatalf("CreateChat second: %v", err)
	}
	if secondChat.ID == chat.ID {
		t.Fatal("second chat reused the first one")
	}
	if _, err := sqlDB.ExecContext(ctx, "UPDATE chats SET username = 'kanal' WHERE id = ?", secondChat.ID); err == nil {
		t.Fatal("duplicate chat username succeeded, want unique constraint violation")
	}
}

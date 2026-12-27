package migrations

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddMigrationContext(upRestoreMessagesChatsSchema, downRestoreMessagesChatsSchemaNoop)
}

// upRestoreMessagesChatsSchema repairs the tables damaged by the AutoMigrate
// rebuilds in migrations 00026/00027. On SQLite gorm AutoMigrate recreated
// messages and chats, dropping every custom index and relaxing NOT NULL
// constraints the Go model does not declare:
//
//   - messages lost idx_messages_updated (GET /api/sync started returning
//     500 "no such index"), idx_messages_edited, idx_messages_chat_created and
//     idx_messages_thread_created, and mentions became nullable;
//   - chats lost the unique idx_chats_username and idx_chats_remote_server,
//     and description/encryption_mode/username became nullable.
//
// The tables are rebuilt with the canonical schema, copying every row and
// turning NULLs into their declared defaults, and all indexes (including the
// ones created from model tags) are recreated in the same transaction.
//
//nolint:dupword // the canonical SQL DDL repeats column types
func upRestoreMessagesChatsSchema(ctx context.Context, tx *sql.Tx) error {
	statements := []string{
		`CREATE TABLE messages_restored (
			id text,
			chat_id text NOT NULL,
			thread_id text,
			from_id text NOT NULL,
			from_nick text NOT NULL,
			text text NOT NULL,
			encrypted numeric NOT NULL DEFAULT false,
			encrypted_payload text NOT NULL DEFAULT '',
			created_at datetime NOT NULL,
			updated_at datetime NOT NULL,
			edited_at datetime,
			reply_to text,
			location text,
			reply_markup text,
			kind text NOT NULL DEFAULT 'text',
			call_id text,
			view_count INTEGER NOT NULL DEFAULT 0,
			mentions TEXT NOT NULL DEFAULT '[]',
			secret_expires_at datetime,
			PRIMARY KEY (id)
		)`,
		`INSERT INTO messages_restored (
			id, chat_id, thread_id, from_id, from_nick, text, encrypted,
			encrypted_payload, created_at, updated_at, edited_at, reply_to,
			location, reply_markup, kind, call_id, view_count, mentions,
			secret_expires_at
		)
		SELECT
			id, chat_id, thread_id, from_id, from_nick, text, encrypted,
			encrypted_payload, created_at, updated_at, edited_at, reply_to,
			location, reply_markup, kind, call_id, view_count,
			CASE WHEN mentions IS NULL OR mentions = '' THEN '[]' ELSE mentions END,
			secret_expires_at
		FROM messages`,
		`DROP TABLE messages`,
		`ALTER TABLE messages_restored RENAME TO messages`,
		`CREATE INDEX IF NOT EXISTS idx_messages_chat_created ON messages(chat_id, created_at, id)`,
		`CREATE INDEX IF NOT EXISTS idx_messages_thread_created ON messages(thread_id, created_at, id)`,
		`CREATE INDEX IF NOT EXISTS idx_messages_call_id ON messages(call_id)`,
		`CREATE INDEX IF NOT EXISTS idx_messages_updated ON messages(updated_at, id, chat_id, thread_id)`,
		`CREATE INDEX IF NOT EXISTS idx_messages_edited ON messages(edited_at, id, chat_id) WHERE edited_at IS NOT NULL`,
		`CREATE INDEX IF NOT EXISTS idx_messages_secret_expires_at ON messages(secret_expires_at)`,

		`CREATE TABLE chats_restored (
			id text,
			type text DEFAULT 'private',
			name text DEFAULT '',
			owner_id text DEFAULT '',
			avatar_file_id text DEFAULT '',
			created_at datetime NOT NULL,
			remote_server text DEFAULT '',
			bot_id text DEFAULT '',
			bot_encryption_mode text DEFAULT '',
			description TEXT NOT NULL DEFAULT '',
			encryption_mode TEXT NOT NULL DEFAULT '',
			username TEXT NOT NULL DEFAULT '',
			key_rotation_required numeric NOT NULL DEFAULT false,
			PRIMARY KEY (id)
		)`,
		`INSERT INTO chats_restored (
			id, type, name, owner_id, avatar_file_id, created_at, remote_server,
			bot_id, bot_encryption_mode, description, encryption_mode, username,
			key_rotation_required
		)
		SELECT
			id, type, name, owner_id, avatar_file_id, created_at, remote_server,
			bot_id, bot_encryption_mode,
			COALESCE(description, ''),
			COALESCE(encryption_mode, ''),
			COALESCE(username, ''),
			COALESCE(key_rotation_required, false)
		FROM chats`,
		`DROP TABLE chats`,
		`ALTER TABLE chats_restored RENAME TO chats`,
		`CREATE INDEX IF NOT EXISTS idx_chats_type ON chats(type)`,
		`CREATE INDEX IF NOT EXISTS idx_chats_bot_id ON chats(bot_id)`,
		`CREATE INDEX IF NOT EXISTS idx_chats_remote_server ON chats(remote_server)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_chats_username ON chats(username) WHERE username <> ''`,
	}

	for _, statement := range statements {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("restore messages/chats schema: %w", err)
		}
	}
	return nil
}

// downRestoreMessagesChatsSchemaNoop is intentionally a no-op: reverting would
// reintroduce the broken schema that drops indexes and constraints.
func downRestoreMessagesChatsSchemaNoop(_ context.Context, _ *sql.Tx) error { return nil }

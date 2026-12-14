package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddMigrationContext(upChatInvites, downChatInvites)
}

// upChatInvites creates the chat_invites table used by channel join links.
func upChatInvites(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	statement := `CREATE TABLE IF NOT EXISTS chat_invites (
		token TEXT PRIMARY KEY,
		chat_id TEXT NOT NULL,
		created_by TEXT NOT NULL,
		created_at DATETIME NOT NULL,
		expires_at DATETIME,
		max_uses INTEGER,
		uses INTEGER NOT NULL DEFAULT 0,
		revoked_at DATETIME
	)`
	if err := gdb.Exec(statement).Error; err != nil {
		return err
	}

	return gdb.Exec(`CREATE INDEX IF NOT EXISTS idx_chat_invites_chat ON chat_invites(chat_id)`).Error
}

// downChatInvites drops the chat_invites table.
func downChatInvites(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	return gdb.Exec(`DROP TABLE IF EXISTS chat_invites`).Error
}

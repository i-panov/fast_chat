package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddMigrationContext(upChatKeyRotation, downChatKeyRotation)
}

// upChatKeyRotation adds the key-rotation flag to chats. It uses an explicit
// ALTER instead of gorm AutoMigrate: on SQLite AutoMigrate may rebuild the
// table to reconcile column definitions, and a rebuild silently drops every
// index and constraint it does not know about (the messages/chats indexes in
// production were lost that way).
func upChatKeyRotation(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}
	exists, err := hasColumn(gdb, "chats", "key_rotation_required")
	if err != nil || exists {
		return err
	}
	return gdb.Exec(`ALTER TABLE chats ADD COLUMN key_rotation_required numeric NOT NULL DEFAULT false`).Error
}

func downChatKeyRotation(_ context.Context, _ *sql.Tx) error { return nil }

package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddMigrationContext(upChannelHandles, downChannelHandles)
}

// upChannelHandles adds the channel handle column and a partial unique index
// so two channels cannot share a handle while unnamed channels stay free.
func upChannelHandles(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	exists, err := hasColumn(gdb, "chats", "username")
	if err != nil {
		return err
	}
	if !exists {
		if err := gdb.Exec(`ALTER TABLE chats ADD COLUMN username TEXT NOT NULL DEFAULT ''`).Error; err != nil {
			return err
		}
	}

	return gdb.Exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_chats_username ON chats(username) WHERE username <> ''`).Error
}

func downChannelHandles(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	_ = gdb.Exec(`DROP INDEX IF EXISTS idx_chats_username`).Error

	return gdb.Exec(`ALTER TABLE chats DROP COLUMN username`).Error
}

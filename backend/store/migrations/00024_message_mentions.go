package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddMigrationContext(upMessageMentions, downMessageMentions)
}

func upMessageMentions(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}
	exists, err := hasColumn(gdb, "messages", "mentions")
	if err != nil || exists {
		return err
	}
	return gdb.Exec(`ALTER TABLE messages ADD COLUMN mentions TEXT NOT NULL DEFAULT '[]'`).Error
}

func downMessageMentions(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}
	return gdb.Exec(`ALTER TABLE messages DROP COLUMN mentions`).Error
}

package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddMigrationContext(upMessageSecretExpiry, downMessageSecretExpiry)
}

// upMessageSecretExpiry adds the nullable secret expiry column and its index
// to messages with explicit statements. AutoMigrate is deliberately avoided:
// on SQLite it can rebuild the table, which drops the custom message indexes
// and constraints the model does not declare (migration 00031 repairs the
// databases where that already happened).
func upMessageSecretExpiry(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}
	exists, err := hasColumn(gdb, "messages", "secret_expires_at")
	if err != nil {
		return err
	}
	if !exists {
		if err := gdb.Exec(`ALTER TABLE messages ADD COLUMN secret_expires_at datetime`).Error; err != nil {
			return err
		}
	}
	return gdb.Exec(`CREATE INDEX IF NOT EXISTS idx_messages_secret_expires_at ON messages(secret_expires_at)`).Error
}

func downMessageSecretExpiry(_ context.Context, _ *sql.Tx) error { return nil }

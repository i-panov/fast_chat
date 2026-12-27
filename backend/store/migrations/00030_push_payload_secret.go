package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddMigrationContext(upPushPayloadSecret, downPushPayloadSecret)
}

// upPushPayloadSecret adds the per-subscription push HMAC secret with an
// explicit ALTER (see migration 00026 for why AutoMigrate is not used on
// existing tables).
func upPushPayloadSecret(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}
	exists, err := hasColumn(gdb, "push_subscriptions", "payload_secret")
	if err != nil || exists {
		return err
	}
	return gdb.Exec(`ALTER TABLE push_subscriptions ADD COLUMN payload_secret text NOT NULL DEFAULT ''`).Error
}

func downPushPayloadSecret(_ context.Context, _ *sql.Tx) error { return nil }

package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddMigrationContext(upAccountKeySignature, downAccountKeySignature)
}

// upAccountKeySignature adds the identity-key signature column to users with
// an explicit ALTER (see migration 00026 for why AutoMigrate is not used on
// existing tables).
func upAccountKeySignature(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}
	exists, err := hasColumn(gdb, "users", "key_identity_sig")
	if err != nil || exists {
		return err
	}
	return gdb.Exec(`ALTER TABLE users ADD COLUMN key_identity_sig text NOT NULL DEFAULT ''`).Error
}

func downAccountKeySignature(_ context.Context, _ *sql.Tx) error { return nil }

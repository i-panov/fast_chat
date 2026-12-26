package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddMigrationContext(upContactAliases, downContactAliases)
}

// upContactAliases creates the per-owner encrypted alias table with explicit
// foreign keys: deleting either account removes the alias rows through the
// pool's foreign_keys(1) pragma.
func upContactAliases(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS contact_aliases (
		owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		contact_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		ciphertext TEXT NOT NULL,
		updated_at DATETIME NOT NULL,
		PRIMARY KEY (owner_id, contact_id)
	)`)
	return err
}

func downContactAliases(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `DROP TABLE IF EXISTS contact_aliases`)
	return err
}

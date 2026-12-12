package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddMigrationContext(upSessionsLookupIndexes, downSessionsLookupIndexes)
}

// upSessionsLookupIndexes serves the bearer-token lookup.
//
// TokenHash already carries its unique index; the rotated token did not, and
// because the lookup spelled both matches as one OR the planner had no usable
// branch for the pair and scanned the session table on every request (4.5ms
// per unknown token on 20k sessions). The lookup is two indexed statements
// now, so prev_token_hash needs its own index.
//
// idx_sessions_revoked_at is dropped: every query that filters on revoked_at
// also filters on user_id (served by idx_sessions_user_device) or on id (the
// primary key), so the index only ever cost writes.
func upSessionsLookupIndexes(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	for _, statement := range []string{
		"CREATE INDEX IF NOT EXISTS idx_sessions_prev_token_hash ON sessions(prev_token_hash)",
		"DROP INDEX IF EXISTS idx_sessions_revoked_at",
	} {
		if err := gdb.Exec(statement).Error; err != nil {
			return err
		}
	}

	return nil
}

func downSessionsLookupIndexes(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	for _, statement := range []string{
		"CREATE INDEX IF NOT EXISTS idx_sessions_revoked_at ON sessions(revoked_at)",
		"DROP INDEX IF EXISTS idx_sessions_prev_token_hash",
	} {
		if err := gdb.Exec(statement).Error; err != nil {
			return err
		}
	}

	return nil
}

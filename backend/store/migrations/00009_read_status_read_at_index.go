package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddMigrationContext(upReadStatusReadAtIndex, downReadStatusReadAtIndexNoop)
}

// upReadStatusReadAtIndex serves the read-receipts delta
// (`ReadStatusesChangedSince`): a chat-scoped range + order on read_at.
// The composite primary key covers (message_id, user_id) point lookups,
// but without this index every sync filesorts the user's receipt history.
func upReadStatusReadAtIndex(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}
	return gdb.Exec("CREATE INDEX IF NOT EXISTS idx_message_read_statuses_read_time " +
		"ON message_read_statuses(read_at, message_id, user_id)").Error
}

func downReadStatusReadAtIndexNoop(_ context.Context, _ *sql.Tx) error {
	return nil
}

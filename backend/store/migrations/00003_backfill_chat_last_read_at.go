package migrations

import (
	"context"
	"database/sql"
	"time"

	"github.com/pressly/goose/v3"
	"gorm.io/gorm"
)

func init() {
	goose.AddMigrationContext(upBackfillChatLastReadAt, downBackfillChatLastReadAtNoop)
}

func upBackfillChatLastReadAt(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}
	return backfillChatLastReadAt(gdb)
}

// downBackfillChatLastReadAtNoop is intentionally a no-op: the backfill only
// fills NULL markers with the migration instant, and NULLing them back would
// hide the unread badge for messages that arrive later. Nothing to undo.
func downBackfillChatLastReadAtNoop(_ context.Context, _ *sql.Tx) error {
	return nil
}

// backfillChatLastReadAt marks existing memberships as read once. The column
// is new: a NULL would either hide the badge for future messages or turn the
// whole history unread. New memberships get the instant at creation.
func backfillChatLastReadAt(db *gorm.DB) error {
	return db.Exec(
		"UPDATE chat_members SET last_read_at = ? WHERE last_read_at IS NULL",
		time.Now().UTC(),
	).Error
}

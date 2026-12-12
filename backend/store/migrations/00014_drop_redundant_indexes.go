package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddMigrationContext(upDropRedundantIndexes, downDropRedundantIndexesNoop)
}

// upDropRedundantIndexes removes indexes that duplicate the prefix of another
// index. AutoMigrate created some of them from `index` tags while the baseline
// migration created a better composite, and together they cost a write on
// every insert for no read.
//
// Dropped (and left to the covering index):
//   - idx_federation_ops_remote_server → idx_federation_ops_peer_created
//   - idx_federation_ops_next_attempt_at → idx_federation_ops_next_attempt
//   - idx_threads_chat_id → idx_threads_chat
//   - idx_messages_chat_id → idx_messages_chat_created
//   - idx_messages_chat_updated → idx_messages_updated (migration 00010): the
//     delta reads in cursor order now, and every remaining chat-scoped read
//     orders by created_at.
func upDropRedundantIndexes(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	for _, index := range []string{
		"idx_federation_ops_remote_server",
		"idx_federation_ops_next_attempt_at",
		"idx_threads_chat_id",
		"idx_messages_chat_id",
		"idx_messages_chat_updated",
	} {
		if err := gdb.Exec("DROP INDEX IF EXISTS " + index).Error; err != nil {
			return err
		}
	}

	return nil
}

// downDropRedundantIndexesNoop is intentionally a no-op: recreating the
// duplicates would only make writes slower again.
func downDropRedundantIndexesNoop(_ context.Context, _ *sql.Tx) error {
	return nil
}

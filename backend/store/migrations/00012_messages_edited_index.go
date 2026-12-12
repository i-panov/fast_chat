package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddMigrationContext(upMessagesEditedIndex, downMessagesEditedIndex)
}

// upMessagesEditedIndex serves the federated edit delta (store.EditedMessagesSince).
//
// Edits are a small fraction of the messages, so the index is partial: it
// holds only rows that were ever edited. Without it, every catch-up tick of
// every peer would walk the whole history of each shared chat to find the
// handful of edited rows, so the delta could not be recovered through
// catch-up at all (a live PATCH that the outbox gave up on was simply lost).
func upMessagesEditedIndex(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	return gdb.Exec("CREATE INDEX IF NOT EXISTS idx_messages_edited " +
		"ON messages(edited_at, id, chat_id) WHERE edited_at IS NOT NULL").Error
}

func downMessagesEditedIndex(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	return gdb.Exec("DROP INDEX IF EXISTS idx_messages_edited").Error
}

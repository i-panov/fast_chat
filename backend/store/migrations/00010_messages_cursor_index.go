package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddMigrationContext(upMessagesCursorIndex, downMessagesCursorIndex)
}

// upMessagesCursorIndex adds the index the message delta is read through.
//
// The delta (store.messagesChangedSince) pages by (updated_at, id) over the
// chats of a user. Read through the chat-first index, every page gathers and
// sorts everything left in those chats: a full history sync was quadratic
// (281 pages took 50s on 140k messages) and a single page cost 340ms without
// planner statistics. An index in the order of the cursor lets the page stop
// after LIMIT rows instead: the same walk takes 0.3s, a page about 1ms.
//
// chat_id and thread_id are trailing columns so the scan stays inside the
// index while it skips rows of the delta's other half and of foreign chats.
func upMessagesCursorIndex(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	return gdb.Exec("CREATE INDEX IF NOT EXISTS idx_messages_updated " +
		"ON messages(updated_at, id, chat_id, thread_id)").Error
}

func downMessagesCursorIndex(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	return gdb.Exec("DROP INDEX IF EXISTS idx_messages_updated").Error
}

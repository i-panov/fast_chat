package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddMigrationContext(upMessageViewCount, downMessageViewCount)
}

// upMessageViewCount adds messages.view_count for channel view counters,
// backfills it from the legacy per-reader rows and drops those rows for
// channels: a channel with thousands of subscribers otherwise stores one
// message_read_statuses row per reader per post forever.
func upMessageViewCount(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	exists, err := hasColumn(gdb, "messages", "view_count")
	if err != nil {
		return err
	}
	if !exists {
		if err := gdb.Exec(`ALTER TABLE messages ADD COLUMN view_count INTEGER NOT NULL DEFAULT 0`).Error; err != nil {
			return err
		}
	}

	if err := gdb.Exec(`
UPDATE messages
SET view_count = (
	SELECT COUNT(*)
	FROM message_read_statuses
	WHERE message_read_statuses.message_id = messages.id
	  AND message_read_statuses.user_id <> messages.from_id
	  AND message_read_statuses.status = 'read'
)
WHERE chat_id IN (SELECT id FROM chats WHERE type = 'channel')
`).Error; err != nil {
		return err
	}

	return gdb.Exec(`
DELETE FROM message_read_statuses
WHERE message_id IN (
	SELECT id FROM messages WHERE chat_id IN (SELECT id FROM chats WHERE type = 'channel')
)
`).Error
}

func downMessageViewCount(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	return gdb.Exec(`ALTER TABLE messages DROP COLUMN view_count`).Error
}

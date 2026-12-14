package migrations

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/pressly/goose/v3"
	"gorm.io/gorm"

	"fast_chat/model"
)

func init() {
	goose.AddMigrationContext(upBaseline, downBaselineNoop)
}

// ChatMember is a frozen copy of store.ChatMember at migration time: the
// membership table with its read marker. Kept here so the baseline does not
// depend on package store (which imports this package).
type ChatMember struct {
	ChatID string `gorm:"primaryKey"`
	UserID string `gorm:"primaryKey"`
	// LastReadAt is the instant the member last read the chat. A nil value
	// means the row predates the unread counter; such chats report zero
	// unread messages instead of counting the whole history.
	LastReadAt *time.Time
}

func upBaseline(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}
	if err := gdb.AutoMigrate(
		&model.User{},
		&model.Session{},
		&model.Chat{},
		&ChatMember{},
		&model.Message{},
		&model.GroupCall{},
		&model.GroupCallKey{},
		&model.MessageReaction{},
		&model.ReactionDeletion{},
		&model.ChatPin{},
		&model.PinnedChat{},
		&model.UserBlock{},
		&model.UserDevice{},
		&model.Thread{},
		&model.File{},
		&model.MessageFile{},
		&model.DeletedMessage{},
		&model.DeletedChat{},
		&model.MessageReadStatus{},
		&model.PushSubscription{},
		&model.FederationOp{},
		&model.FederationCursor{},
		&model.Bot{},
		&model.BotChat{},
		&model.BotUpdate{},
		&model.BotCallbackQuery{},
		&model.BotFatherState{},
		&model.AdminAuditLog{},
		&model.ChatInvite{},
		&model.PeerKey{},
		&model.FederationPolicy{},
	); err != nil {
		return err
	}
	return createBaselineIndexes(gdb)
}

// downBaselineNoop is intentionally a no-op: the baseline creates the schema,
// and rolling it back would destroy user data. There is no safe Down.
func downBaselineNoop(_ context.Context, _ *sql.Tx) error {
	return nil
}

// createBaselineIndexes adds the secondary indexes that the hot read paths rely
// on. AutoMigrate only creates the primary key index, so without these
// every chat lookup, message fetch, and file-dedup query does a full
// table scan.
//
// CREATE INDEX IF NOT EXISTS is idempotent on SQLite, so this is safe
// to run on a database that already has the indexes.
func createBaselineIndexes(db *gorm.DB) error {
	// Files can share a hash (same content uploaded under different
	// names), so the hash index must not be unique. Older databases have
	// a UNIQUE idx_files_hash created by the model's old uniqueIndex tag;
	// drop it so the CREATE INDEX below rebuilds a plain index.
	if err := db.Exec("DROP INDEX IF EXISTS idx_files_hash").Error; err != nil {
		return err
	}

	statements := []string{
		// Messages: GetMessages / GetMessage / pagination all filter by
		// chat_id and order by (created_at, id). A composite index
		// serves both the WHERE and the ORDER BY.
		"CREATE INDEX IF NOT EXISTS idx_messages_chat_created ON messages(chat_id, created_at, id)",

		// Threads: every thread-scoped read (list messages, resolve the
		// parent) filters by thread_id and orders by created_at, so it needs
		// the same composite shape as the chat index.
		"CREATE INDEX IF NOT EXISTS idx_messages_thread_created ON messages(thread_id, created_at, id)",

		// ChatMember: GetUserChats looks up chats by user_id, and
		// enrichChat looks up members by chat_id. Both columns are
		// needed for the N+1 batch fix to stay cheap as the table grows.
		"CREATE INDEX IF NOT EXISTS idx_chat_members_user ON chat_members(user_id)",
		"CREATE INDEX IF NOT EXISTS idx_chat_members_chat ON chat_members(chat_id)",

		// Files: UploadFile dedupes by sha256 hash on every upload.
		"CREATE INDEX IF NOT EXISTS idx_files_hash ON files(hash)",

		// Threads: GetThreadsForChat filters by chat_id.
		"CREATE INDEX IF NOT EXISTS idx_threads_chat ON threads(chat_id)",

		// Threads: one thread per parent message. The application checks this
		// before inserting, but only a unique index makes concurrent creates
		// safe: the loser hits the constraint and maps to ErrThreadExists.
		"CREATE UNIQUE INDEX IF NOT EXISTS idx_threads_chat_parent ON threads(chat_id, parent_message_id)",

		// MessageFile: batch lookups filter by message_id; ServeFile
		// authorization also joins the other way by file_id.
		"CREATE INDEX IF NOT EXISTS idx_message_files_message ON message_files(message_id)",
		"CREATE INDEX IF NOT EXISTS idx_message_files_file ON message_files(file_id)",

		// Sync delta queries scan messages and tombstones by chat_id
		// filtered by timestamp.
		"CREATE INDEX IF NOT EXISTS idx_messages_chat_updated ON messages(chat_id, updated_at)",
		"CREATE INDEX IF NOT EXISTS idx_deleted_messages_chat_time ON deleted_messages(chat_id, deleted_at)",
		"CREATE INDEX IF NOT EXISTS idx_deleted_chats_user_time ON deleted_chats(user_id, deleted_at)",

		// MessageReadStatus: batch lookups by message_id for loading
		// read statuses; user lookups for sync queries.
		"CREATE INDEX IF NOT EXISTS idx_message_read_statuses_message ON message_read_statuses(message_id)",
		"CREATE INDEX IF NOT EXISTS idx_message_read_statuses_user ON message_read_statuses(user_id)",

		// Chats: the federation lists the peers of this server and the chats
		// it shares with them. Both filter by remote_server, which would
		// otherwise mean a full scan of the chats table every poll.
		"CREATE INDEX IF NOT EXISTS idx_chats_remote_server ON chats(remote_server)",

		// FederationOp: the outbox picks the operations that are due and
		// checks, for every peer, that no earlier operation of that peer is
		// still waiting. The composite index serves both the barrier and the
		// ordering.
		"CREATE INDEX IF NOT EXISTS idx_federation_ops_peer_created ON federation_ops(remote_server, created_at, id)",

		// FederationOp: DueFederationOps filters by next_attempt_at on every
		// tick, so the due scan needs its own index rather than walking the
		// peer/created one.
		"CREATE INDEX IF NOT EXISTS idx_federation_ops_next_attempt ON federation_ops(next_attempt_at)",
	}

	for _, stmt := range statements {
		if err := db.Exec(stmt).Error; err != nil {
			return err
		}
	}

	return CreateBaselineGroupCallIndexes(db)
}

// GroupCallActiveIndexName is a frozen copy of the store constant: one active
// call per chat.
const GroupCallActiveIndexName = "idx_group_calls_active_chat"

// CreateBaselineGroupCallIndexes enforces one active call per chat. The partial
// unique index makes the invariant hold under concurrent joins, while ended
// rows keep their history and do not collide. The same index serves the
// active-call lookup by chat_id.
func CreateBaselineGroupCallIndexes(db *gorm.DB) error {
	statement := fmt.Sprintf(
		"CREATE UNIQUE INDEX IF NOT EXISTS %s ON group_calls(chat_id) WHERE status = '%s'",
		GroupCallActiveIndexName, model.GroupCallStatusActive,
	)

	return db.Exec(statement).Error
}

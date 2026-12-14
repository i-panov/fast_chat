package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
	"gorm.io/gorm"
)

func init() {
	goose.AddMigrationContext(upChatRolesAndChannelColumns, downChatRolesAndChannelColumns)
}

// upChatRolesAndChannelColumns gives every chat member a role and the chat its
// channel columns.
//
// The role column starts as 'member' for everyone and is then corrected for
// owners: before this migration "who may manage the chat" was decided by
// chats.owner_id alone, so the owner row is the only one that differs. Groups
// keep behaving exactly as before (only the owner manages); the role exists so
// a channel can have several admins.
//
//nolint:goconst // migration SQL legitimately repeats the table name
func upChatRolesAndChannelColumns(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	// Default 'member' makes the column safe for rows written by an older
	// binary that does not know about roles yet. Each ADD is guarded: a
	// database built from the model definitions (the test harness does that
	// through AutoMigrate) already carries the column, and ALTER would fail
	// with "duplicate column name".
	columns := []struct {
		table     string
		name      string
		statement string
	}{
		{"chat_members", "role", `ALTER TABLE chat_members ADD COLUMN role TEXT NOT NULL DEFAULT 'member'`},
		{"chats", "description", `ALTER TABLE chats ADD COLUMN description TEXT NOT NULL DEFAULT ''`},
		{"chats", "encryption_mode", `ALTER TABLE chats ADD COLUMN encryption_mode TEXT NOT NULL DEFAULT ''`},
	}
	for _, column := range columns {
		exists, err := hasColumn(gdb, column.table, column.name)
		if err != nil {
			return err
		}
		if exists {
			continue
		}
		if err := gdb.Exec(column.statement).Error; err != nil {
			return err
		}
	}

	// Promote the owner row of every owned chat. Chats without an owner
	// (private chats and the self chat) keep everyone as a plain member.
	return gdb.Exec(`
UPDATE chat_members
SET role = 'owner'
WHERE EXISTS (
	SELECT 1 FROM chats
	WHERE chats.id = chat_members.chat_id
	  AND chats.owner_id = chat_members.user_id
	  AND chats.owner_id <> ''
)`).Error
}

// downChatRolesAndChannelColumns drops the columns. SQLite rewrites the table
// on DROP COLUMN, which is fine here: the baseline schema is the source of
// truth and a re-run of up restores the defaults.
func downChatRolesAndChannelColumns(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}
	for _, statement := range []string{
		`ALTER TABLE chat_members DROP COLUMN role`,
		`ALTER TABLE chats DROP COLUMN description`,
		`ALTER TABLE chats DROP COLUMN encryption_mode`,
	} {
		if err := gdb.Exec(statement).Error; err != nil {
			return err
		}
	}
	return nil
}

// hasColumn reports whether table already carries name. pragma_table_info is a
// table-valued function in SQLite, so this works without parsing the PRAGMA
// output and without depending on the gorm migrator's table-name handling.
func hasColumn(gdb *gorm.DB, table, name string) (bool, error) {
	var count int64
	if err := gdb.Raw(
		"SELECT COUNT(*) FROM pragma_table_info(?) WHERE name = ?", table, name,
	).Scan(&count).Error; err != nil {
		return false, err
	}
	return count > 0, nil
}

package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
	"gorm.io/gorm"

	"fast_chat/model"
)

func init() {
	goose.AddMigrationContext(upDeleteNoemailUsers, downDeleteNoemailUsersNoop)
}

func upDeleteNoemailUsers(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}
	return deleteNoemailUsers(gdb)
}

// downDeleteNoemailUsersNoop is intentionally a no-op: the migration deletes
// rows (users without email from the old registration system), and deleted
// rows cannot be restored. Irreversible by nature.
func downDeleteNoemailUsersNoop(_ context.Context, _ *sql.Tx) error {
	return nil
}

// deleteNoemailUsers removes users without email (from the old registration
// system).
func deleteNoemailUsers(db *gorm.DB) error {
	return db.Where("email = '' OR email IS NULL").Delete(&model.User{}).Error
}

package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
	"gorm.io/gorm"

	"fast_chat/model"
)

func init() {
	goose.AddMigrationContext(upLegacyUserColumnNames, downLegacyUserColumnNamesNoop)
}

func upLegacyUserColumnNames(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}
	return migrateLegacyUserColumnNames(gdb)
}

// downLegacyUserColumnNamesNoop is intentionally a no-op: the rename only
// ever touched development databases from before the username column, and
// renaming it back would break the current schema. One-way by design.
func downLegacyUserColumnNamesNoop(_ context.Context, _ *sql.Tx) error {
	return nil
}

// migrateLegacyUserColumnNames renames the old users.nick column before
// AutoMigrate adds users.username. The project had no production users, but a
// development database may still carry the old shape.
func migrateLegacyUserColumnNames(db *gorm.DB) error {
	if !db.Migrator().HasTable(&model.User{}) {
		return nil
	}
	hasNick := db.Migrator().HasColumn(&model.User{}, "nick")
	hasUsername := db.Migrator().HasColumn(&model.User{}, "username")
	switch {
	case hasNick && !hasUsername:
		return db.Exec("ALTER TABLE users RENAME COLUMN nick TO username").Error
	case hasNick && hasUsername:
		if err := db.Exec("UPDATE users SET username = nick WHERE username = ''").Error; err != nil {
			return err
		}
		return db.Exec("ALTER TABLE users DROP COLUMN nick").Error
	default:
		return nil
	}
}

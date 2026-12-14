//nolint:dupl // auto-migrate-only migration, structurally identical to siblings
package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"

	"fast_chat/model"
)

func init() {
	goose.AddMigrationContext(upChannelKeys, downChannelKeys)
}

func upChannelKeys(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	return gdb.AutoMigrate(&model.ChannelKey{})
}

func downChannelKeys(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	return gdb.Migrator().DropTable(&model.ChannelKey{})
}

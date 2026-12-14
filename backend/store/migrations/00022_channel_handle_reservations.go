//nolint:dupl // auto-migrate-only migration, structurally identical to siblings
package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"

	"fast_chat/model"
)

func init() {
	goose.AddMigrationContext(upChannelHandleReservations, downChannelHandleReservations)
}

func upChannelHandleReservations(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	return gdb.AutoMigrate(&model.ChannelHandleReservation{})
}

func downChannelHandleReservations(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	return gdb.Migrator().DropTable(&model.ChannelHandleReservation{})
}

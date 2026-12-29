package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"

	"fast_chat/model"
)

func init() {
	goose.AddMigrationContext(upServerSettings, downServerSettings)
}

func upServerSettings(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}
	return gdb.AutoMigrate(&model.ServerSettings{})
}

func downServerSettings(_ context.Context, _ *sql.Tx) error { return nil }

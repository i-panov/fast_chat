package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"

	"fast_chat/model"
)

func init() {
	goose.AddMigrationContext(upMessageSecretExpiry, downMessageSecretExpiry)
}

func upMessageSecretExpiry(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	return gdb.AutoMigrate(&model.Message{})
}

func downMessageSecretExpiry(_ context.Context, _ *sql.Tx) error {
	return nil
}

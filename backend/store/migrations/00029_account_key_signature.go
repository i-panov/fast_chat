package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"

	"fast_chat/model"
)

func init() {
	goose.AddMigrationContext(upAccountKeySignature, downAccountKeySignature)
}

func upAccountKeySignature(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}
	return gdb.AutoMigrate(&model.User{})
}

func downAccountKeySignature(_ context.Context, _ *sql.Tx) error { return nil }

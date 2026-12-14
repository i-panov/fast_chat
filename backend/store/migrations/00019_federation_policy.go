//nolint:dupl // auto-migrate-only migration, structurally identical to siblings
package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"

	"fast_chat/model"
)

func init() {
	goose.AddMigrationContext(upFederationPolicy, downFederationPolicy)
}

func upFederationPolicy(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	return gdb.AutoMigrate(&model.FederationPolicy{})
}

func downFederationPolicy(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	return gdb.Migrator().DropTable(&model.FederationPolicy{})
}

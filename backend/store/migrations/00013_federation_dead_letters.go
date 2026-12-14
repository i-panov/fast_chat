//nolint:dupl // auto-migrate-only migration, structurally identical to siblings
package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"

	"fast_chat/model"
)

func init() {
	goose.AddMigrationContext(upFederationDeadLetters, downFederationDeadLetters)
}

// upFederationDeadLetters creates the durable dead-letter queue: operations
// the outbox gave up on outlive the process there, so they can be inspected
// and replayed after a restart.
func upFederationDeadLetters(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	return gdb.AutoMigrate(&model.FederationDeadLetter{})
}

func downFederationDeadLetters(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}

	return gdb.Migrator().DropTable(&model.FederationDeadLetter{})
}

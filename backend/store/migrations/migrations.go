// Package migrations holds the versioned, one-shot SQLite migrations for
// the store. Each file 00001_*.go … 00008_*.go registers exactly one goose
// Go migration that ports one step of the old InitDB sequence
// (migrateLegacyUserColumnNames, AutoMigrate, backfills, index builds,
// cleanups, timestamp passes). The bodies are frozen copies of the store
// helpers: migrations must stay runnable against old databases, so they
// deliberately do not track later refactors of package store.
//
// All migrations are registered with goose.AddMigrationContext and run
// inside the migration transaction through *sql.Tx, wrapped into a *gorm.DB
// per migration. Down migrations are explicit no-ops: every step is one-way
// (rows are deleted or rewritten), and re-running Up on a migrated database
// applies nothing.
package migrations

import (
	"context"
	"database/sql"
	"time"

	"github.com/glebarez/sqlite"
	"github.com/pressly/goose/v3"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// LatestVersion is the newest migration version. Bump it when adding a new
// 00009_*.go file.
const LatestVersion = 21

// Apply runs every pending migration against a database opened the same way
// InitDB opens it. It is a no-op on a database that already carries the
// latest version. The provider reads migrations from the global registry
// populated by the init functions of this package, so it needs no migration
// directory on disk and works the same in tests and in a deployed binary.
func Apply(ctx context.Context, sqlDB *sql.DB) error {
	p, err := goose.NewProvider(goose.DialectSQLite3, sqlDB, nil)
	if err != nil {
		return err
	}
	_, err = p.Up(ctx)
	return err
}

// openGormTx wraps a goose-provided migration transaction into the *gorm.DB
// the ported migration bodies expect. The wrapper runs every statement on
// the transaction's own connection, so migrations never wait on the pool:
// with a single-connection pool and goose holding that connection for the
// migration, opening a separate pooled *gorm.DB inside the migration would
// deadlock. The config mirrors InitDB: warnings only, and UTC for
// GORM-filled timestamps (see InitDB's NowFunc comment).
func openGormTx(tx *sql.Tx) (*gorm.DB, error) {
	return gorm.Open(sqlite.Dialector{Conn: tx}, &gorm.Config{
		Logger:  logger.Default.LogMode(logger.Warn),
		NowFunc: func() time.Time { return time.Now().UTC() },
	})
}

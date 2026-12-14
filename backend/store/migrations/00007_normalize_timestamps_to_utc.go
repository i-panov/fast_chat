package migrations

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/pressly/goose/v3"
	"gorm.io/gorm"
)

func init() {
	goose.AddMigrationContext(upNormalizeTimestampsToUTC, downNormalizeTimestampsToUTCNoop)
}

func upNormalizeTimestampsToUTC(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}
	return NormalizeTimestampsToUTC(gdb)
}

// downNormalizeTimestampsToUTCNoop is intentionally a no-op: the pass
// rewrites stored offsets to UTC in place, and the original offsets are not
// kept anywhere. One-way by design.
func downNormalizeTimestampsToUTCNoop(_ context.Context, _ *sql.Tx) error {
	return nil
}

// Frozen copies of the store column names: the pass compares and rewrites
// these timestamp columns.
const (
	fieldCreatedAt = "created_at"
	fieldUpdatedAt = "updated_at"
	fieldEditedAt  = "edited_at"
	fieldEndedAt   = "ended_at"
)

// UTCTimestampColumns lists every persisted timestamp that is later filtered
// or ordered by a SQL comparison, grouped by table.
//
// Timestamps are stored as text carrying a numeric UTC offset, so `>=`, `<`
// and ORDER BY on them are lexicographic over the wall-clock digits, not over
// the instant. That is only sound while every value carries the same offset as
// the bound cursor: sync deltas bind a UTC `since` (service.Sync stamps
// ServerNow in UTC), so a row written in a zone west of UTC was compared as
// "09:59:31-04:00" >= "12:59:32Z" and silently dropped. Pinning every column
// to UTC keeps those comparisons honest, and keeps idx_messages_chat_updated
// usable — wrapping the column in unixepoch() would parse each row at runtime
// and force a scan.
//
//nolint:goconst // migration data table, string literal is clearer than a const
var UTCTimestampColumns = map[string][]string{
	"messages":              {fieldCreatedAt, fieldUpdatedAt, fieldEditedAt},
	"chats":                 {fieldCreatedAt},
	"threads":               {fieldCreatedAt},
	"files":                 {fieldCreatedAt},
	"deleted_messages":      {"deleted_at"},
	"deleted_chats":         {"deleted_at"},
	"message_read_statuses": {"read_at"},
	"push_subscriptions":    {fieldCreatedAt},
	"users":                 {"key_backup_at"},
	// The outbox filters by next_attempt_at and orders by created_at, so
	// both columns are compared in SQL like the ones above. The cursor of
	// the catch-up is only compared in Go and stays out of the list.
	"federation_ops": {fieldCreatedAt, "next_attempt_at"},
	// Group-call timestamps are not compared in SQL yet, but they are stored
	// instants like the others; the pass keeps the invariant future-proof.
	"group_calls":     {"started_at", fieldEndedAt},
	"group_call_keys": {fieldCreatedAt},
}

// NormalizeTimestampsToUTC rewrites stored timestamps that carry a non-zero
// offset into UTC, so databases created before this change keep comparing
// correctly against UTC cursors.
//
// A table that does not exist yet is skipped rather than treated as a failure:
// UTCTimestampColumns lists every persisted timestamp, and a future schema
// change that drops or defers one must not disable the pass for the other
// columns. Real errors are still reported, aggregated.
func NormalizeTimestampsToUTC(db *gorm.DB) error {
	var errs []error

	for table, columns := range UTCTimestampColumns {
		if !db.Migrator().HasTable(table) {
			continue
		}

		for _, column := range columns {
			if err := normalizeTimestampColumnUTC(db, table, column); err != nil {
				errs = append(errs, fmt.Errorf("normalize %s.%s: %w", table, column, err))
			}
		}
	}

	return errors.Join(errs...)
}

// normalizeTimestampColumnUTC converts one column in place.
//
// Values the driver wrote always carry an explicit offset ("+00:00", "-04:00"
// or "Z"), so those are the only ones it can round-trip without guessing a
// zone; values with no offset at all can only be the frozen column default
// that RepairFrozenUpdatedAt deals with, and are deliberately left alone.
//
// The filter matches nothing once a column is already UTC, so the migration
// is idempotent: re-running it rewrites nothing (and goose records the
// version, so Up never re-runs it anyway). The probe still scans the column
// once per migrated database; as a one-shot migration that scan is paid on
// upgrade, not on every boot the way the old per-boot pass paid it.
// normalizeBatchSize bounds one normalize write transaction. Each chunk runs
// in its own savepoint so a large legacy database does not accumulate every
// rewrite in memory or exceed the statement size — but the outer goose
// transaction still holds the write lock for the whole migration, so
// concurrent traffic waits. That tradeoff is acceptable for a one-shot
// upgrade and is exactly why this must not run per boot.
const normalizeBatchSize = 500

func normalizeTimestampColumnUTC(db *gorm.DB, table, column string) error {
	qual := table + "." + column

	convertible := qual + " IS NOT NULL AND substr(" + qual + ", -6) <> '+00:00'" +
		" AND (substr(" + qual + ", -1) = 'Z' OR substr(" + qual + ", -6, 1) IN ('+', '-'))"

	var pendingCount int64
	if err := db.Raw("SELECT count(*) FROM " + table + " WHERE " + convertible).
		Row().Scan(&pendingCount); err != nil {
		return err
	}

	if pendingCount == 0 {
		return nil
	}

	type rewrite struct {
		rowID int64
		when  time.Time
	}

	var lastRowID int64

	for {
		rows, err := db.Raw(
			"SELECT rowid, "+qual+" FROM "+table+" WHERE "+convertible+" AND rowid > ? ORDER BY rowid LIMIT ?",
			lastRowID, normalizeBatchSize,
		).Rows()
		if err != nil {
			return err
		}

		batch := make([]rewrite, 0, normalizeBatchSize)
		chunkLast := lastRowID

		for rows.Next() {
			var rw rewrite

			if err := rows.Scan(&rw.rowID, &rw.when); err != nil {
				if cerr := rows.Close(); cerr != nil {
					return cerr
				}
				return err
			}

			chunkLast = rw.rowID

			if rw.when.IsZero() {
				continue
			}

			batch = append(batch, rewrite{rowID: rw.rowID, when: rw.when.UTC()})
		}

		if rowsErr := rows.Err(); rowsErr != nil {
			if cerr := rows.Close(); cerr != nil {
				return cerr
			}
			return rowsErr
		}

		if err := rows.Close(); err != nil {
			return err
		}

		if len(batch) > 0 {
			if err := db.Transaction(func(tx *gorm.DB) error {
				for _, rw := range batch {
					if err := tx.Exec("UPDATE "+table+" SET "+column+" = ? WHERE rowid = ?", rw.when, rw.rowID).Error; err != nil {
						return err
					}
				}

				return nil
			}); err != nil {
				return err
			}
		}

		if chunkLast == lastRowID {
			return nil
		}

		lastRowID = chunkLast
	}
}

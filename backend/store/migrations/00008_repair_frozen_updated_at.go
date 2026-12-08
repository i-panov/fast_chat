package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
	"gorm.io/gorm"
)

func init() {
	goose.AddMigrationContext(upRepairFrozenUpdatedAt, downRepairFrozenUpdatedAtNoop)
}

func upRepairFrozenUpdatedAt(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}
	return repairFrozenUpdatedAt(gdb)
}

// downRepairFrozenUpdatedAtNoop is intentionally a no-op: the repair rewrites
// poisoned updated_at values in place, and the frozen values carry no
// information worth restoring. One-way by design.
func downRepairFrozenUpdatedAtNoop(_ context.Context, _ *sql.Tx) error {
	return nil
}

// repairFrozenUpdatedAt fixes messages poisoned by the `default:0` tag that
// model.Message used to carry on CreatedAt/UpdatedAt. GORM resolved that tag
// to a concrete instant while parsing the schema and then wrote it into every
// insert that omitted the fields — the whole inbound federation path, which
// builds the message itself. Those rows then failed the `updated_at >= since`
// filter of every sync delta and were never delivered to a catch-up client.
//
// The comparison runs over unixepoch, not over the stored text: timestamps
// carry numeric offsets, so a lexicographic `<` compares wall-clock digits
// instead of instants (an edit at 09:31-04:00 after a creation at 13:30+00:00
// reads as "09:31" < "13:30" and would be clobbered). InitDB normalizes to
// UTC first; the epoch comparison keeps the repair correct even if it ever
// runs before normalization.
func repairFrozenUpdatedAt(db *gorm.DB) error {
	return db.Exec("UPDATE messages SET updated_at = created_at WHERE unixepoch(updated_at) < unixepoch(created_at)").Error
}

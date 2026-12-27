package migrations

import (
	"context"
	"database/sql"
	"time"

	"github.com/pressly/goose/v3"

	"fast_chat/model"
)

func init() {
	goose.AddMigrationContext(upFederationPolicySingleton, downFederationPolicySingleton)
}

// upFederationPolicySingleton moves the policy from a mode-keyed table (where
// changing the mode inserted a second row and reads picked the alphabetically
// smallest one) to a fixed singleton row. The most recently updated existing
// row wins; a fresh database gets the historical default "open".
func upFederationPolicySingleton(ctx context.Context, tx *sql.Tx) error {
	type legacyPolicy struct {
		Mode      string
		Allowlist string
		Blocklist string
		UpdatedAt time.Time
	}
	var legacy []legacyPolicy
	rows, err := tx.QueryContext(ctx, `SELECT mode, allowlist, blocklist, updated_at
		FROM federation_policies ORDER BY updated_at DESC, mode ASC LIMIT 1`)
	if err == nil {
		for rows.Next() {
			var row legacyPolicy
			if scanErr := rows.Scan(&row.Mode, &row.Allowlist, &row.Blocklist, &row.UpdatedAt); scanErr == nil {
				legacy = append(legacy, row)
			}
		}
		if closeErr := rows.Close(); closeErr != nil {
			return closeErr
		}
	}

	if _, err := tx.ExecContext(ctx, `DROP TABLE IF EXISTS federation_policies`); err != nil {
		return err
	}
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}
	if err := gdb.AutoMigrate(&model.FederationPolicy{}); err != nil {
		return err
	}

	policy := model.FederationPolicy{ID: 1, Mode: "open", UpdatedAt: time.Now().UTC()}
	if len(legacy) > 0 {
		policy.Mode = legacy[0].Mode
		policy.Allowlist = legacy[0].Allowlist
		policy.Blocklist = legacy[0].Blocklist
		policy.UpdatedAt = legacy[0].UpdatedAt
	}
	return gdb.Create(&policy).Error
}

func downFederationPolicySingleton(_ context.Context, _ *sql.Tx) error {
	return nil
}

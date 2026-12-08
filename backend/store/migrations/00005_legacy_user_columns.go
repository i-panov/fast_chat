package migrations

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"time"

	"github.com/pressly/goose/v3"
	"gorm.io/gorm"

	"fast_chat/internal/ids"
	"fast_chat/model"
)

func init() {
	goose.AddMigrationContext(upLegacyUserColumns, downLegacyUserColumnsNoop)
}

// legacyDeviceID is a frozen copy of the store constant: the device id
// assigned to sessions backfilled for pre-sessions users.
const legacyDeviceID = "legacy"

// hashToken is a frozen copy of the store helper: the SHA-256 hex digest of
// a bearer token. Tokens are stored hashed so that a leaked database does
// not expose live sessions.
func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))

	return hex.EncodeToString(sum[:])
}

func upLegacyUserColumns(_ context.Context, tx *sql.Tx) error {
	gdb, err := openGormTx(tx)
	if err != nil {
		return err
	}
	return migrateLegacyUserColumns(gdb)
}

// downLegacyUserColumnsNoop is intentionally a no-op: the migration drops the
// legacy token columns after backfilling sessions, and the plaintext tokens
// are gone. Irreversible by nature.
func downLegacyUserColumnsNoop(_ context.Context, _ *sql.Tx) error {
	return nil
}

// migrateLegacyUserColumns is the one-way migration away from the
// users.token legacy mirror. It runs after the sessions table exists:
// existing users with a valid legacy token get a session, then the columns
// are dropped.
//
// It is a no-op on a fresh database and on a database that has already been
// migrated.
func migrateLegacyUserColumns(db *gorm.DB) error {
	if !db.Migrator().HasColumn(&model.User{}, "token") {
		return nil
	}

	var rows []struct {
		ID             string
		Token          string
		TokenExpiresAt time.Time
	}
	if err := db.Raw("SELECT id, token, token_expires_at FROM users").Scan(&rows).Error; err != nil {
		return err
	}

	now := time.Now().UTC()
	for _, row := range rows {
		if row.Token == "" {
			continue
		}
		var count int64
		if err := db.Model(&model.Session{}).Where("user_id = ?", row.ID).Count(&count).Error; err != nil {
			return err
		}
		if count > 0 {
			continue
		}
		tokenHash := row.Token
		if len(tokenHash) != 64 {
			tokenHash = hashToken(tokenHash)
		}
		session := model.Session{
			ID:         ids.Generate(),
			UserID:     row.ID,
			DeviceID:   legacyDeviceID,
			DeviceName: "Legacy session",
			TokenHash:  tokenHash,
			CreatedAt:  now,
			LastSeenAt: now,
			ExpiresAt:  row.TokenExpiresAt.UTC(),
		}
		if err := db.Create(&session).Error; err != nil {
			return err
		}
	}

	if err := db.Exec("DROP INDEX IF EXISTS idx_users_token").Error; err != nil {
		return err
	}
	if err := db.Exec("ALTER TABLE users DROP COLUMN token").Error; err != nil {
		return err
	}
	return db.Exec("ALTER TABLE users DROP COLUMN token_expires_at").Error
}

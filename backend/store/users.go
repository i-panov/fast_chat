package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"gorm.io/gorm"

	"fast_chat/internal/ids"
	"fast_chat/model"
)

const (
	fieldKeyBackup   = "key_backup"
	fieldKeyBackupAt = "key_backup_at"
)

var (
	ErrNicknameTaken = errors.New("nickname already taken")
	ErrEmailTaken    = errors.New("email already taken")
	ErrUserNotFound  = errors.New("user not found")
)

// GenerateID returns a random 128-bit identifier. It is a wrapper over
// internal/ids so that packages without a database dependency can generate
// identifiers too.
func GenerateID() string {
	return ids.Generate()
}

// hashToken returns the SHA-256 hex digest of a bearer token. Tokens are
// stored hashed so that a leaked database does not expose live sessions.
//
// Deliberately unsalted and unpeppered (accepted risk, no migration):
// tokens are 128-bit random values from ids.Generate, so offline brute
// force of the hash is infeasible without the plaintext; if the database
// leaks, a pepper kept in the server config would likely leak alongside
// it. An HMAC pepper is a documented follow-up, not done here.
func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))

	return hex.EncodeToString(sum[:])
}

// escapeLike escapes LIKE wildcards so user input cannot turn a search
// into a wildcard match (e.g. "%" matching every user).
func escapeLike(value string) string {
	r := strings.NewReplacer(
		`\`, `\\`,
		`%`, `\%`,
		`_`, `\_`,
	)

	return r.Replace(value)
}

// CreateUserWithSession creates the account and its first session in one
// transaction. The returned token is plaintext and sent to the client once.
func (s *Store) CreateUserWithSession(
	ctx context.Context, email, username, displayName, serverDomain, deviceID, deviceName, userAgent string, ttl time.Duration,
) (*model.User, *model.Session, string, error) {

	if ttl <= 0 {
		return nil, nil, "", errInvalidTTL
	}

	fullID := username + ":" + serverDomain
	now := time.Now().UTC()
	token, err := ids.TryGenerate()
	if err != nil {
		return nil, nil, "", fmt.Errorf("generate session token: %w", err)
	}

	user := &model.User{
		ID:          fullID,
		Email:       email,
		Username:    username,
		DisplayName: displayName,
	}
	sessionID, idErr := ids.TryGenerate()
	if idErr != nil {
		return nil, nil, "", fmt.Errorf("generate session id: %w", idErr)
	}
	session := &model.Session{
		ID:         sessionID,
		UserID:     fullID,
		DeviceID:   deviceID,
		DeviceName: truncateDeviceName(deviceName),
		TokenHash:  hashToken(token),
		UserAgent:  truncateUserAgent(userAgent),
		CreatedAt:  now,
		LastSeenAt: now,
		ExpiresAt:  now.Add(ttl),
	}
	if session.DeviceID == "" {
		session.DeviceID = "legacy-" + GenerateID()
	}

	// Shared namespace check runs inside the write transaction: a concurrent
	// channel rename/create must not slip a colliding handle between check and
	// insert, and a database error must not be mistaken for "handle is free".
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		free, err := channelHandleFreeTx(tx, username, "")
		if err != nil {
			return err
		}
		if !free {
			return ErrNicknameTaken
		}
		if err := tx.Create(user).Error; err != nil {
			return err
		}
		return tx.Create(session).Error
	})
	if err != nil {
		// Match the column with or without table qualification
		// ("users.email" and bare "email" both occur across sqlite driver
		// versions): an unqualified Contains("email") would also misclassify
		// id/token collisions, and any other UNIQUE failure must stay a
		// raw error.
		msg := err.Error()
		if strings.Contains(msg, "UNIQUE constraint failed") {
			switch {
			case strings.Contains(msg, ".email") || strings.Contains(msg, ": email"):
				return nil, nil, "", ErrEmailTaken
			case strings.Contains(msg, ".username") || strings.Contains(msg, ": username"):
				return nil, nil, "", ErrNicknameTaken
			}
		}

		return nil, nil, "", err
	}

	// Return the plaintext token to the caller (it is sent to the client
	// exactly once); only the hash is persisted.
	user.Token = token

	return user, session, token, nil
}

// CreateUser keeps the pre-session signature working for callers that do not
// have device information: it creates the account with a legacy session.
func (s *Store) CreateUser(ctx context.Context, email, username, serverDomain string, tokenExpiry time.Duration) (*model.User, error) {
	if tokenExpiry <= 0 {
		tokenExpiry = 24 * time.Hour
	}
	user, _, _, err := s.CreateUserWithSession(ctx, email, username, username, serverDomain, legacyDeviceID, "Legacy session", "", tokenExpiry)
	return user, err
}

// UpdateUserAvatar points the user at an uploaded file. An empty fileID
// clears the avatar.
func (s *Store) UpdateUserAvatar(ctx context.Context, userID, fileID string) (*model.User, error) {
	var user model.User
	if err := s.db.WithContext(ctx).First(&user, "id = ?", userID).Error; err != nil {
		return nil, err
	}
	if err := s.db.WithContext(ctx).Model(&model.User{}).Where("id = ?", userID).
		Update("avatar_file_id", fileID).Error; err != nil {
		return nil, err
	}
	user.AvatarFileID = fileID
	return &user, nil
}

// UpdateUserDisplayName changes the display name of an account or bot. The
// username (and therefore every id derived from it) stays untouched.
func (s *Store) UpdateUserDisplayName(ctx context.Context, userID, name string) error {
	res := s.db.WithContext(ctx).Model(&model.User{}).
		Where("id = ?", userID).
		Update("display_name", name)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrUserNotFound
	}
	return nil
}

// GetUsersByAvatarFileID returns the users who use fileID as their avatar.
func (s *Store) GetUsersByAvatarFileID(ctx context.Context, fileID string) ([]string, error) {
	if fileID == "" {
		return nil, nil
	}
	var userIDs []string
	err := s.db.WithContext(ctx).Model(&model.User{}).
		Where("avatar_file_id = ?", fileID).
		Pluck("id", &userIDs).Error
	return userIDs, err
}

// GetUserByToken resolves a bearer token through the sessions table, so only
// active, unexpired sessions authenticate.
func (s *Store) GetUserByToken(ctx context.Context, token string) (*model.User, bool) {
	_, user, ok := s.GetSessionByToken(ctx, token)
	return user, ok
}

func (s *Store) GetUserByID(ctx context.Context, id string) (*model.User, bool) {
	user, err := s.GetUserByIDE(ctx, id)
	return user, err == nil && user != nil
}

// GetUserByIDE distinguishes a missing user (nil, nil) from a storage
// failure, so an outage is not reported as a deleted account.
//
//nolint:nilnil // a missing user is not a storage error
func (s *Store) GetUserByIDE(ctx context.Context, id string) (*model.User, error) {
	var user model.User
	err := s.db.WithContext(ctx).First(&user, "id = ?", id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &user, nil
}

// GetUserByEmail resolves a user by their verified email address.

// GetUserByUsername resolves a user by their nickname. Used to check handle
// collisions in the shared user/channel namespace.
func (s *Store) GetUserByUsername(ctx context.Context, username string) (*model.User, bool) {
	user, err := s.GetUserByUsernameE(ctx, username)
	return user, err == nil && user != nil
}

// GetUserByUsernameE distinguishes a free/missing handle (nil, nil) from a
// storage failure during a collision check.
//
//nolint:nilnil // a missing user is not a storage error
func (s *Store) GetUserByUsernameE(ctx context.Context, username string) (*model.User, error) {
	var user model.User
	err := s.db.WithContext(ctx).Where("username = ?", username).First(&user).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &user, nil
}

func (s *Store) GetUserByEmail(ctx context.Context, email string) (*model.User, bool) {
	user, err := s.GetUserByEmailE(ctx, email)
	return user, err == nil && user != nil
}

// GetUserByEmailE distinguishes a missing account (nil, nil) from a storage
// failure; VerifyCode must not consume a one-time code when the lookup failed.
//
//nolint:nilnil // a missing account is not a storage error
func (s *Store) GetUserByEmailE(ctx context.Context, email string) (*model.User, error) {
	var user model.User
	err := s.db.WithContext(ctx).Where("email = ?", email).First(&user).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &user, nil
}

// PublicUserByID resolves a user for display. Unlike GetUserByID it never
// drops an unknown id: a federated user has no local users row, and a block
// placed on one must stay visible (and therefore removable) in the settings
// list. The fallback nick is the local part of the federated id
// ("nick:domain").
func (s *Store) PublicUserByID(ctx context.Context, id string) model.PublicUser {
	user, err := s.GetUserByIDE(ctx, id)
	if err != nil {
		slog.Warn("PublicUserByID: failed to load user", "userID", id, "err", err)
	}
	if user != nil {
		return user.Public()
	}

	nick := id
	if idx := strings.Index(id, ":"); idx > 0 {
		nick = id[:idx]
	}

	return model.PublicUser{ID: id, Username: nick, Nick: nick, DisplayName: nick}
}

const fieldPublicKey = "public_key"

// ErrStaleMasterKey reports a key upload older than the stored version.
var ErrStaleMasterKey = errors.New("stale E2EE key version")

// ErrMasterKeyVersionInvalid reports an out-of-range key version or a jump
// large enough to permanently block future rotations.
var ErrMasterKeyVersionInvalid = errors.New("invalid E2EE key version")

const (
	maxMasterKeyVersion    = 1<<31 - 1
	maxMasterKeyVersionJmp = 1000
)

// UpdateUserMasterKey stores the account's master public key pair and its
// version. The private halves never reach the server.
func (s *Store) UpdateUserMasterKey(ctx context.Context, userID, publicKey, identityPublicKey string, version int) error {
	return s.UpdateUserMasterKeyWithSig(ctx, userID, publicKey, identityPublicKey, "", version)
}

// UpdateUserMasterKeyWithSig stores the keys together with the account
// identity signature over the published key.
func (s *Store) UpdateUserMasterKeyWithSig(ctx context.Context, userID, publicKey, identityPublicKey, keyIdentitySig string, version int) error {
	version = max(version, 1)
	if version > maxMasterKeyVersion {
		return ErrMasterKeyVersionInvalid
	}
	// An upload may advance the version by a bounded step, or repeat the
	// exact same key (a lost response retry). A different key or identity
	// under an old/equal version is a rollback: it would leave the server
	// handing out a key that the rotating device cannot read or peers cannot
	// verify. A huge jump could pin key_version near the limit and block
	// every later rotation.
	minVersion := max(version-maxMasterKeyVersionJmp, 0)
	result := s.db.WithContext(ctx).Model(&model.User{}).
		Where(
			`id = ? AND (
				(key_version < ? AND key_version >= ?)
				OR (key_version = ? AND (public_key = ? OR public_key = '')
					AND (identity_public_key = ? OR identity_public_key = ''))
			)`,
			userID, version, minVersion, version, publicKey, identityPublicKey,
		).
		Updates(map[string]any{
			fieldPublicKey:        publicKey,
			"identity_public_key": identityPublicKey,
			"key_identity_sig":    keyIdentitySig,
			"key_version":         version,
		})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return ErrStaleMasterKey
	}
	return nil
}

// GetUserMasterKey returns the account's master public keys and version.
func (s *Store) GetUserMasterKey(ctx context.Context, userID string) (string, string, int, bool) {
	publicKey, identityKey, _, version, ok := s.GetUserMasterKeyWithSig(ctx, userID)
	return publicKey, identityKey, version, ok
}

// GetUserMasterKeyWithSig returns the account's master public keys, the
// identity signature over the published key and the current version.
func (s *Store) GetUserMasterKeyWithSig(ctx context.Context, userID string) (string, string, string, int, bool) {
	var user model.User
	if err := s.db.WithContext(ctx).Select("public_key", "identity_public_key", "key_identity_sig", "key_version").
		Where("id = ?", userID).First(&user).Error; err != nil || user.PublicKey == "" {
		return "", "", "", 0, false
	}
	version := user.KeyVersion
	version = max(version, 1)
	return user.PublicKey, user.IdentityPublicKey, user.KeyIdentitySig, version, true
}

// ErrStaleKeyBackup reports a backup whose version does not match the
// published master key. Without this guard a device that missed a rotation
// could overwrite the backup of the current key with an older private key.
var ErrStaleKeyBackup = errors.New("stale E2EE key backup")

// SetKeyBackup stores the client-encrypted private key backup blob for a
// user. The server never decrypts it; it only stores and returns it.
func (s *Store) SetKeyBackup(ctx context.Context, userID, blob string, version int) error {
	now := time.Now().UTC()
	result := s.db.WithContext(ctx).Model(&model.User{}).
		Where("id = ? AND key_version = ?", userID, max(version, 1)).
		Updates(map[string]any{fieldKeyBackup: blob, fieldKeyBackupAt: now})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return ErrStaleKeyBackup
	}
	return nil
}

// GetKeyBackup returns the stored backup blob; ok=false when none exists.
func (s *Store) GetKeyBackup(ctx context.Context, userID string) (string, bool) {
	blob, err := s.GetKeyBackupE(ctx, userID)
	return blob, err == nil && blob != ""
}

// GetKeyBackupE returns the stored backup blob ("" when none exists) and
// reports storage failures instead of presenting an outage as "no backup".
func (s *Store) GetKeyBackupE(ctx context.Context, userID string) (string, error) {
	var user model.User
	err := s.db.WithContext(ctx).Select(fieldKeyBackup).First(&user, "id = ?", userID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return user.KeyBackup, nil
}

// DeleteKeyBackup removes a user's backup blob (key revocation).
func (s *Store) DeleteKeyBackup(ctx context.Context, userID string, version int) error {
	result := s.db.WithContext(ctx).Model(&model.User{}).
		Where("id = ? AND key_version = ?", userID, max(version, 1)).
		Updates(map[string]any{fieldKeyBackup: "", fieldKeyBackupAt: nil})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return ErrStaleKeyBackup
	}
	return nil
}

func (s *Store) GetUsersByIDs(ctx context.Context, userIDs []string) map[string]string {
	out := make(map[string]string, len(userIDs))
	if len(userIDs) == 0 {
		return out
	}

	var rows []struct {
		ID       string
		Username string
	}

	for part := range chunked(userIDs, deleteBatchIDs) {
		var page []struct {
			ID       string
			Username string
		}
		query := s.db.WithContext(ctx).Model(&model.User{}).
			Where("id IN ?", part).
			Select(`id, COALESCE(NULLIF(display_name, ''), username) AS username`)
		if err := query.Scan(&page).Error; err != nil {
			slog.Warn("GetUsersByIDs failed", "err", err)
			return map[string]string{}
		}

		rows = append(rows, page...)
	}

	for _, r := range rows {
		out[r.ID] = r.Username
	}

	return out
}

const maxLocalSearchResults = 50

// SearchUsers returns users whose username or display name contains the query (case-insensitive),
// excluding excludeID. NOTE: LIKE '%...%' prevents index usage in SQLite.
// Acceptable for the expected user base (<10K users). If performance becomes
// an issue, add a FTS5 virtual table and migrate SearchUsers to MATCH.
func (s *Store) SearchUsers(ctx context.Context, query, excludeID string) []model.PublicUser {
	pattern := escapeLike(strings.ToLower(query))

	var users []model.User
	// A bounded result set: the search box has no pagination, and an
	// unbounded LIKE scan over every account is both a privacy leak and a
	// cheap way to load the server. Bots their owner deleted are excluded:
	// they keep their users row (the history needs it) but must not be
	// discoverable anymore.
	if err := s.db.WithContext(ctx).
		Where(`(LOWER(username) LIKE ? ESCAPE '\' OR LOWER(display_name) LIKE ? ESCAPE '\') AND id != ?`, "%"+pattern+"%", "%"+pattern+"%", excludeID).
		Where("id NOT IN (SELECT user_id FROM bots WHERE deleted_at IS NOT NULL)").
		Limit(maxLocalSearchResults).
		Find(&users).Error; err != nil {
		slog.Warn("SearchUsers failed", "err", err)
		return []model.PublicUser{}
	}

	if len(users) == 0 {
		return []model.PublicUser{}
	}

	s.onlineMu.RLock()
	defer s.onlineMu.RUnlock()

	out := make([]model.PublicUser, 0, len(users))
	for i := range users {
		_, online := s.online[users[i].ID]
		users[i].Online = online
		out = append(out, users[i].Public())
	}

	return out
}

// GetUsersFullByIDs returns users keyed by id in bounded chunks, for callers
// that render many members at once.
func (s *Store) GetUsersFullByIDs(ctx context.Context, userIDs []string) map[string]*model.User {
	out := make(map[string]*model.User, len(userIDs))
	for chunk := range chunked(userIDs, deleteBatchIDs) {
		var users []model.User
		if err := s.db.WithContext(ctx).Where("id IN ?", chunk).Find(&users).Error; err != nil {
			slog.Warn("GetUsersFullByIDs failed", "err", err)
			continue
		}
		for idx := range users {
			out[users[idx].ID] = &users[idx]
		}
	}
	return out
}

// LastSeenByUserIDs returns the newest session activity of each account. The
// sessions row is the durable presence trail: it is touched by every
// authenticated request and by the open SSE stream, throttled by the store,
// and outlives a disconnect. A user without any retained session is absent
// from the map, which the caller renders as "not seen".
func (s *Store) LastSeenByUserIDs(ctx context.Context, userIDs []string) map[string]time.Time {
	out := make(map[string]time.Time, len(userIDs))
	for chunk := range chunked(userIDs, deleteBatchIDs) {
		var sessions []model.Session
		if err := s.db.WithContext(ctx).
			Select("user_id", "last_seen_at").
			Where("user_id IN ?", chunk).
			Find(&sessions).Error; err != nil {
			slog.Warn("LastSeenByUserIDs failed", "err", err)
			continue
		}
		for idx := range sessions {
			session := &sessions[idx]
			if session.LastSeenAt.After(out[session.UserID]) {
				out[session.UserID] = session.LastSeenAt
			}
		}
	}
	return out
}

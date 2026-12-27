package service

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"time"

	"fast_chat/config"
	"fast_chat/internal/filestage"
	"fast_chat/model"
)

// Orphan file GC. A file is orphaned when its message was deleted, an edit
// dropped the attachment, or the upload never made it into a message. The
// bytes stay on disk forever without this sweep.
const (
	orphanFileRetention     = 7 * 24 * time.Hour
	orphanFileSweepInterval = 24 * time.Hour
	orphanFileBatch         = 200

	// defaultMaxUnattachedFileBytes is used when a test service has no
	// configured upload quota. Production always sets Uploads.MaxUnattachedFileBytes.
	defaultMaxUnattachedFileBytes = config.DefaultMaxUnattachedFileBytes
)

// ErrUploadQuotaExceeded reports that the user's unattached uploads are at the
// cap and the new file would exceed it.
var ErrUploadQuotaExceeded = errors.New("upload quota exceeded")

// RunFileGC sweeps orphaned uploads immediately and then once a day until the
// context is cancelled.
func (s *Service) RunFileGC(ctx context.Context, interval time.Duration) {
	if s.cfg == nil || s.cfg.Uploads.Dir == "" {
		return
	}
	if interval <= 0 {
		interval = orphanFileSweepInterval
	}

	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	s.sweepOrphanFiles(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.sweepOrphanFiles(ctx)
		}
	}
}

func (s *Service) sweepOrphanFiles(ctx context.Context) {
	before := time.Now().UTC().Add(-orphanFileRetention)

	s.fileMu.Lock()
	defer s.fileMu.Unlock()

	// Crashed uploads leave their stage files behind; the startup sweep alone
	// is not enough for a long-lived process.
	if _, err := filestage.SweepStaleTempFiles(s.cfg.Uploads.Dir, orphanFileSweepInterval); err != nil {
		log().Warn("failed to sweep stale upload temp files", "err", err)
	}

	// Federated attachment placeholders have no local bytes and their own
	// retention: the local sweep below only walks uploaded files.
	if removed, err := s.repos.Files.PruneRemoteFilesBefore(ctx, before, orphanFileBatch); err != nil {
		log().Warn("remote file placeholder cleanup failed", "err", err)
	} else if removed > 0 {
		log().Info("removed orphaned remote file placeholders", "count", removed)
	}

	for {
		deleted, paths, err := s.repos.Files.DeleteOrphanFilesBefore(ctx, before, orphanFileBatch)
		if err != nil {
			if !errors.Is(err, context.Canceled) {
				log().Warn("orphan file GC failed", "err", err)
			}
			return
		}

		for _, path := range paths {
			s.removeUploadedFile(path)
		}

		if deleted == 0 || deleted < orphanFileBatch {
			return
		}
	}
}

// removeUploadedFile deletes one stored upload after checking that the path
// still resolves inside the uploads directory (a corrupted row must not become
// an arbitrary file delete).
func (s *Service) removeUploadedFile(relativePath string) {
	if !filestage.IsInsideUploads(s.cfg.Uploads.Dir, relativePath) {
		log().Warn("orphan file GC: refusing path outside uploads", "path", relativePath)
		return
	}

	full := filepath.Join(s.cfg.Uploads.Dir, relativePath)

	if err := os.Remove(full); err != nil && !errors.Is(err, os.ErrNotExist) {
		log().Warn("orphan file GC: cannot remove file", "path", relativePath, "err", err)
	}
}

// maxUnattachedFileBytes returns the configured quota for one account's
// uploads that are not attached to a message or an avatar. Such files live
// for the whole orphan retention window, so without the cap one account can
// fill the instance disk with uploads that are never used.
func (s *Service) maxUnattachedFileBytes() int64 {
	if s.cfg != nil && s.cfg.Uploads.MaxUnattachedFileBytes > 0 {
		return s.cfg.Uploads.MaxUnattachedFileBytes
	}
	return defaultMaxUnattachedFileBytes
}

// maxUserStorageBytes returns the configured total per-account storage quota.
func (s *Service) maxUserStorageBytes() int64 {
	if s.cfg != nil && s.cfg.Uploads.MaxUserStorageBytes > 0 {
		return s.cfg.Uploads.MaxUserStorageBytes
	}
	return max(config.DefaultMaxUserStorageBytes, defaultMaxUnattachedFileBytes)
}

// EnsureUploadQuota rejects an upload that would push the user's unattached
// files past the configured quota. It is checked before the bytes hit the
// disk, so a rejected upload costs nothing. It is only a fast-path: the
// final insert must recheck under fileMu via CreateUploadedFile, or two
// uploads racing past a nearly-exhausted quota both succeed.
func (s *Service) EnsureUploadQuota(ctx context.Context, userID string, size int64) error {
	return s.checkUploadQuota(ctx, userID, size)
}

// checkUploadQuota reports whether size bytes still fit into the user's
// remaining unattached-upload quota. Callers that go on to insert a file row
// must call it while holding s.fileMu: the check and the insert have to be
// atomic, or two concurrent uploads both pass. The only exception is the
// EnsureUploadQuota fast-path, which deliberately runs without the lock
// before any bytes hit the disk.
func (s *Service) checkUploadQuota(ctx context.Context, userID string, size int64) error {
	if size <= 0 {
		return nil
	}

	used, err := s.repos.Files.UnattachedFileBytes(ctx, userID)
	if err != nil {
		return err
	}
	if used+size > s.maxUnattachedFileBytes() {
		return ErrUploadQuotaExceeded
	}
	total, err := s.repos.Files.UserFileBytes(ctx, userID)
	if err != nil {
		return err
	}
	if total+size > s.maxUserStorageBytes() {
		return ErrUploadQuotaExceeded
	}

	return nil
}

// CreateUploadedFile records an upload after rechecking the quota under
// fileMu, so the check and the store.SaveFileEncrypted insert are atomic:
// of two uploads that both passed the early EnsureUploadQuota fast-path,
// the loser gets ErrUploadQuotaExceeded instead of silently exceeding the
// cap.
func (s *Service) CreateUploadedFile(
	ctx context.Context,
	hash, mimeType string,
	size int64,
	originalName, storagePath, uploader string,
	encrypted bool,
) (*model.File, error) {

	s.fileMu.Lock()
	defer s.fileMu.Unlock()

	if err := s.checkUploadQuota(ctx, uploader, size); err != nil {
		return nil, err
	}

	return s.repos.Files.SaveFileEncrypted(ctx, hash, mimeType, size, originalName, storagePath, uploader, encrypted)
}

// IsHexString reports whether s is a non-empty lowercase hex string. It is
// a thin alias for filestage.IsHexDigest, kept for existing callers:
// uppercase is rejected here — every production path lowercases the value
// (strings.ToLower) before checking, so client-supplied uppercase still
// validates after normalization.
func IsHexString(s string) bool {
	return filestage.IsHexDigest(s)
}

// FileUploadCheck is the outcome of a deduplication lookup. When Deduped is
// true the transport must respond with Check.File and must NOT create a new
// physical file; ExactMatch tells it which status code to use (200 when the
// exact hash+name record is returned as-is, 201 when a new record pointed at
// an already-stored physical file).
type FileUploadCheck struct {
	File       *model.File
	ExactMatch bool
}

// FileUpload describes the content of an upload.
type FileUpload struct {
	Hash         string
	MimeType     string
	Size         int64
	OriginalName string
	// Uploader is the account that performs the upload. It owns the file
	// record, and only the owner may attach the file to a message.
	Uploader string
	// Encrypted marks an upload whose content is ciphertext. Such an upload
	// is never deduplicated: every user encrypts the same content with their
	// own key, so the bytes on disk are not interchangeable.
	Encrypted bool
}

// DedupFileByHash looks up an uploaded file by its plaintext content hash and
// returns the record to respond with:
//
//   - encrypted upload → never deduplicated: every user encrypts the same
//     content with their own key, so the bytes on disk are not interchangeable
//     and reusing another user's ciphertext would break decryption;
//   - the caller's own (hash, original name) record → reused as-is;
//   - the same hash uploaded by somebody else → a new record owned by the
//     caller that points at the already-stored physical file;
//   - unknown hash → Deduped=false so the transport stages the upload.
//
// The caller must not create a physical file when Deduped is true.
func (s *Service) DedupFileByHash(ctx context.Context, upload *FileUpload) (FileUploadCheck, bool, error) {
	if upload.Encrypted {
		return FileUploadCheck{}, false, nil
	}

	// Serialize with the orphan sweep: it may delete the shared blob of this
	// hash, and a record created after that would point at nothing.
	s.fileMu.Lock()
	defer s.fileMu.Unlock()

	exact, err := s.repos.Files.FindFileByHashAndNameE(ctx, upload.Hash, upload.OriginalName, upload.Uploader)
	if err != nil {
		return FileUploadCheck{}, false, err
	}
	if exact != nil && s.storedBlobExists(exact.StoragePath) {
		return FileUploadCheck{File: exact, ExactMatch: true}, true, nil
	}

	existing, err := s.repos.Files.FindFileByHashForUploaderE(ctx, upload.Hash, upload.Uploader)
	if err != nil {
		return FileUploadCheck{}, false, err
	}
	if existing != nil && s.storedBlobExists(existing.StoragePath) {
		// The new record counts toward the caller's unattached quota just
		// like a fresh upload, so recheck under the same fileMu before
		// inserting — otherwise a dedup-hit bypasses the quota entirely.
		if err := s.checkUploadQuota(ctx, upload.Uploader, upload.Size); err != nil {
			return FileUploadCheck{}, false, err
		}
		saved, err := s.repos.Files.SaveFile(
			ctx, upload.Hash, upload.MimeType, upload.Size,
			upload.OriginalName, existing.StoragePath, upload.Uploader,
		)
		if err != nil {
			return FileUploadCheck{}, false, err
		}

		return FileUploadCheck{File: saved}, true, nil
	}

	// Miss: the caller is about to stage a brand-new physical file, so the
	// quota applies here too — without this a dedup-miss bypasses the
	// check that CreateUploadedFile enforces on insert.
	if err := s.checkUploadQuota(ctx, upload.Uploader, upload.Size); err != nil {
		return FileUploadCheck{}, false, err
	}

	return FileUploadCheck{}, false, nil
}

// storedBlobExists reports whether the bytes of a stored record are still on
// disk. A dedup hit must not reuse a path the GC already removed: the caller
// would get a 404 forever, and re-uploading the same content would hit the
// same broken record again. Reporting "not stored" lets the upload stage the
// bytes and heal the file with a fresh record.
func (s *Service) storedBlobExists(storagePath string) bool {
	if storagePath == "" || s.cfg == nil || s.cfg.Uploads.Dir == "" {
		return false
	}

	if _, err := os.Stat(filepath.Join(s.cfg.Uploads.Dir, storagePath)); err != nil {
		return false
	}

	return true
}

// UserCanAccessFile reports whether the user may read the file: either
// because they uploaded it, or because it is attached to a message in a chat
// they belong to, or because it is a group chat avatar.
func (s *Service) UserCanAccessFile(ctx context.Context, userID, fileID string) bool {
	file, err := s.repos.Files.GetFile(ctx, fileID)
	if err != nil {
		return false
	}

	// The uploader keeps access to their own upload: they hold the content
	// anyway, and the record is what a message attachment points at.
	if file.UploadedBy == userID {
		return true
	}

	// Profile avatars are visible to authenticated users, except to someone
	// in a block relationship with the avatar owner.
	if owners, err := s.repos.Users.GetUsersByAvatarFileID(ctx, fileID); err == nil && len(owners) > 0 {
		for _, ownerID := range owners {
			if !s.IsBlockedBetween(ctx, userID, ownerID) {
				return true
			}
		}
		return false
	}

	return s.canReachFileThroughChat(ctx, userID, fileID)
}

// canReachFileThroughChat reports whether the file is attached to a message
// in a chat the user belongs to, or is the avatar of such a chat.
func (s *Service) canReachFileThroughChat(ctx context.Context, userID, fileID string) bool {
	chatIDs, err := s.repos.Files.GetFileChats(ctx, fileID)
	if err == nil && len(chatIDs) > 0 {
		chats, err := s.repos.Chats.GetChatsByIDs(ctx, chatIDs)
		if err == nil {
			for i := range chats {
				if IsMember(&chats[i], userID) {
					return true
				}
			}
		}
	}

	avatarChatIDs, err := s.repos.Chats.GetChatsByAvatarFileID(ctx, fileID)
	if err == nil && len(avatarChatIDs) > 0 {
		chats, err := s.repos.Chats.GetChatsByIDs(ctx, avatarChatIDs)
		if err == nil {
			for i := range chats {
				if IsMember(&chats[i], userID) {
					return true
				}
			}
		}
	}

	return false
}

// canAttachFile reports whether the user may attach the file to a message.
// Only the uploader may: a file id or a content hash that leaked from a chat
// must not become a way to keep the content after leaving that chat.
//
// Records written before the ownership column existed have no owner and stay
// attachable by the users who can already reach them through a chat.
func (s *Service) canAttachFile(ctx context.Context, userID, fileID string) bool {
	file, err := s.repos.Files.GetFile(ctx, fileID)
	if err != nil {
		return false
	}

	if file.UploadedBy == userID {
		return true
	}

	if file.UploadedBy == "" {
		return s.canReachFileThroughChat(ctx, userID, fileID)
	}

	return false
}

// CanAttachFile reports whether the user may attach the file to a message or
// use it as a group avatar.
func (s *Service) CanAttachFile(ctx context.Context, userID, fileID string) bool {
	return s.canAttachFile(ctx, userID, fileID)
}

// ResolveMessageFiles turns the client-supplied file ids and content hashes
// into the list of files the sender is allowed to attach. Unknown or
// forbidden references are dropped instead of rejected: a stale client may
// still name a file that was removed in the meantime, and the message itself
// is worth delivering.
//
// The hashes are resolved inside the caller's own files, so "the server
// already has this content" cannot be used to attach somebody else's upload.
func (s *Service) ResolveMessageFiles(ctx context.Context, userID string, fileIDs, fileHashes []string) []string {
	resolved, err := s.ResolveMessageFilesE(ctx, userID, fileIDs, fileHashes)
	if err != nil {
		log().Warn("failed to resolve message files", "userID", userID, "err", err)
	}

	return resolved
}

// ResolveMessageFilesE is ResolveMessageFiles with storage failures surfaced
// instead of treating them as "the user owns no such file".
func (s *Service) ResolveMessageFilesE(ctx context.Context, userID string, fileIDs, fileHashes []string) ([]string, error) {
	out := make([]string, 0, len(fileIDs)+len(fileHashes))
	seen := make(map[string]struct{}, len(fileIDs)+len(fileHashes))

	appendFile := func(id string) {
		if id == "" {
			return
		}

		if _, ok := seen[id]; ok {
			return
		}

		seen[id] = struct{}{}
		out = append(out, id)
	}

	for _, fileID := range fileIDs {
		if s.canAttachFile(ctx, userID, fileID) {
			appendFile(fileID)

			continue
		}

		log().Info("dropping file attachment the sender may not attach", "fileID", fileID, "userID", userID)
	}

	for _, hash := range fileHashes {
		file, err := s.repos.Files.FindFileByHashForUploaderE(ctx, hash, userID)
		if err != nil {
			return nil, err
		}
		if file == nil {
			legacy, err := s.repos.Files.FindLegacyFileByHashE(ctx, hash)
			if err != nil {
				return nil, err
			}
			if legacy != nil && s.canReachFileThroughChat(ctx, userID, legacy.ID) {
				file = legacy
			}
		}

		if file == nil {
			log().Info("dropping file attachment the sender does not own", "hash", hash, "userID", userID)

			continue
		}

		appendFile(file.ID)
	}

	return out, nil
}

// FileVisibleToServer reports whether a file is attached to a chat that has a
// member on serverDomain. It is the access check for the federation file
// proxy: the peer requests bytes on behalf of its local member.
//
// Trust boundary: the peer itself enforces per-user ACLs on its side, and the
// sending server trusts it to do so. Inbound proxying here checks only chat
// membership (a member of the peer server on one of the file's chats), not
// which local user of the peer asked.
func (s *Service) FileVisibleToServer(ctx context.Context, fileID, serverDomain string) bool {
	if serverDomain == "" {
		return false
	}
	chatIDs, err := s.repos.Files.GetFileChats(ctx, fileID)
	if err != nil {
		return false
	}
	chats, err := s.repos.Chats.GetChatsByIDs(ctx, chatIDs)
	if err != nil {
		return false
	}
	for i := range chats {
		for _, memberID := range chats[i].Members {
			if UserIDBelongsToServer(memberID, serverDomain) {
				return true
			}
		}
	}
	return false
}

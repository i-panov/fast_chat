package service

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"

	"fast_chat/config"
	"fast_chat/model"
	"fast_chat/store"
)

func newTestService(t *testing.T) *Service {
	t.Helper()

	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}

	if err := db.AutoMigrate(&model.User{}, &model.Session{}, &model.Chat{}, &store.ChatMember{}, &model.Message{}, &model.GroupCall{}, &model.GroupCallKey{}, &model.MessageReaction{}, &model.ReactionDeletion{}, &model.ChatPin{}, &model.PinnedChat{}, &model.UserBlock{}, &model.UserDevice{}, &model.Thread{}, &model.File{}, &model.MessageFile{}, &model.DeletedMessage{}, &model.DeletedChat{}, &model.PushSubscription{},
		&model.MessageReadStatus{}, &model.FederationOp{}, &model.FederationCursor{}, &model.Bot{}, &model.BotChat{}, &model.BotUpdate{}, &model.BotCallbackQuery{}, &model.BotFatherState{}, &model.AdminAuditLog{}); err != nil {
		t.Fatal(err)
	}

	cfg := &config.Config{
		Server: config.ServerConfig{Domain: "localhost:8080", Port: 8080},
		CORS:   config.CORSConfig{Origin: "*"},
		Auth: config.AuthConfig{
			TokenExpiry:        24 * time.Hour,
			TokenExpiryWarning: 5 * time.Minute,
			MaxSessionsPerUser: 50,
		},
		Uploads: config.UploadsConfig{Dir: t.TempDir()},
	}

	return New(store.New(db), cfg, nil, nil)
}

// storeBlob writes the physical bytes of a file record: the dedup path checks
// that the blob is still on disk before it reuses the record.
func storeBlob(t *testing.T, s *Service, relativePath string) {
	t.Helper()

	full := filepath.Join(s.cfg.Uploads.Dir, relativePath)
	if err := os.MkdirAll(filepath.Dir(full), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte("content"), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestIsHexString(t *testing.T) {
	// Contract is lowercase-only (alias for filestage.IsHexDigest):
	// production paths normalize client input with strings.ToLower before
	// checking, so uppercase validates after normalization but the helper
	// itself rejects it. "ABCDEF" == false pins that strictness — an
	// uppercase-accepting helper would silently widen the digest contract.
	cases := []struct {
		in   string
		want bool
	}{
		{"", false},
		{"0123456789abcdef", true},
		{"ABCDEF", false},
		{"deadbeef", true},
		{"zz", false},
		{"abcdefg", false},
		{"0x12", false},
		{"-1", false},
	}
	for _, c := range cases {
		if got := IsHexString(c.in); got != c.want {
			t.Errorf("IsHexString(%q)=%v want %v", c.in, got, c.want)
		}
	}
}

func TestDedupFileByHash_ExactPairReuse(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	stored, err := s.store.SaveFile(ctx, "hash-abc", "image/png", 10, "a.png", "20060102/one", "alice:local")
	if err != nil {
		t.Fatal(err)
	}
	storeBlob(t, s, stored.StoragePath)

	check, deduped, err := s.DedupFileByHash(ctx, &FileUpload{
		Hash:         "hash-abc",
		MimeType:     "image/png",
		Size:         10,
		OriginalName: "a.png",
		Uploader:     "alice:local",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !deduped {
		t.Fatal("expected deduped")
	}
	if !check.ExactMatch {
		t.Fatal("expected exact match reuse")
	}
	if check.File == nil || check.File.ID != stored.ID {
		t.Fatalf("expected replayed record %q, got %v", stored.ID, check.File)
	}

	if count := countFiles(t, s, "hash-abc"); count != 1 {
		t.Fatalf("exact reuse must not create a new record, got %d", count)
	}
}

func TestDedupFileByHash_NewNameNewRecord(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	stored, err := s.store.SaveFile(ctx, "hash-abc", "image/png", 10, "a.png", "20060102/one", "alice:local")
	if err != nil {
		t.Fatal(err)
	}
	storeBlob(t, s, stored.StoragePath)

	check, deduped, err := s.DedupFileByHash(ctx, &FileUpload{
		Hash:         "hash-abc",
		MimeType:     "image/png",
		Size:         10,
		OriginalName: "b.png",
		Uploader:     "alice:local",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !deduped {
		t.Fatal("expected deduped")
	}
	if check.ExactMatch {
		t.Fatal("expected NOT exact match for a new name")
	}
	if check.File == nil || check.File.OriginalName != "b.png" {
		t.Fatalf("expected new record named b.png, got %+v", check.File)
	}

	if count := countFiles(t, s, "hash-abc"); count != 2 {
		t.Fatalf("expected two records sharing the hash, got %d", count)
	}
}

// A second user uploading the same content gets their own record: the record
// carries the uploader, and only the uploader may attach the file.
func TestDedupFileByHash_OtherUserGetsOwnRecord(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	first, err := s.store.SaveFile(ctx, "hash-abc", "image/png", 10, "a.png", "20060102/one", "alice:local")
	if err != nil {
		t.Fatal(err)
	}
	storeBlob(t, s, first.StoragePath)

	check, deduped, err := s.DedupFileByHash(ctx, &FileUpload{
		Hash:         "hash-abc",
		MimeType:     "image/png",
		Size:         10,
		OriginalName: "a.png",
		Uploader:     "bob:local",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !deduped {
		t.Fatal("expected deduped")
	}
	if check.File == nil || check.File.ID == first.ID {
		t.Fatalf("expected a separate record for the second uploader, got %+v", check.File)
	}
	if check.File.UploadedBy != "bob:local" {
		t.Fatalf("expected the record to belong to bob, got %q", check.File.UploadedBy)
	}
	if check.File.StoragePath != first.StoragePath {
		t.Fatalf("expected the physical file to be shared, got %q", check.File.StoragePath)
	}
}

// An encrypted upload holds a per-user ciphertext, so it must never be
// deduplicated against another user's file.
func TestDedupFileByHash_EncryptedNeverDeduped(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	if _, err := s.store.SaveFile(ctx, "hash-abc", "application/octet-stream", 10, "a.png", "20060102/one", "alice:local"); err != nil {
		t.Fatal(err)
	}

	check, deduped, err := s.DedupFileByHash(ctx, &FileUpload{
		Hash:         "hash-abc",
		MimeType:     "application/octet-stream",
		Size:         10,
		OriginalName: "a.png",
		Uploader:     "bob:local",
		Encrypted:    true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if deduped {
		t.Fatal("expected NOT deduped for an encrypted upload")
	}
	if check.File != nil {
		t.Fatalf("expected nil file, got %+v", check.File)
	}
}

// A record whose blob the GC already removed must not be reused: pointing a new
// upload at missing bytes would answer 404 forever and block re-uploading the
// same content.
func TestDedupFileByHash_HealsAMissingBlob(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	// The row exists, the bytes do not: exactly the state a dedup↔GC race used
	// to leave behind.
	if _, err := s.store.SaveFile(ctx, "hash-abc", "image/png", 10, "a.png", "20060102/gone", "alice:local"); err != nil {
		t.Fatal(err)
	}

	check, deduped, err := s.DedupFileByHash(ctx, &FileUpload{
		Hash:         "hash-abc",
		MimeType:     "image/png",
		Size:         10,
		OriginalName: "a.png",
		Uploader:     "alice:local",
	})
	if err != nil {
		t.Fatal(err)
	}
	if deduped {
		t.Fatalf("a record without bytes must not be reused, got %+v", check.File)
	}
}

func TestEnsureUploadQuota(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	if err := s.EnsureUploadQuota(ctx, "alice:local", 1<<20); err != nil {
		t.Fatalf("a small upload must pass: %v", err)
	}

	saved, err := s.store.SaveFile(ctx, "hash-big", "video/mp4", maxUnattachedFileBytes, "big.mp4", "20060102/big", "alice:local")
	if err != nil {
		t.Fatal(err)
	}
	storeBlob(t, s, saved.StoragePath)

	if err := s.EnsureUploadQuota(ctx, "alice:local", 1); !errors.Is(err, ErrUploadQuotaExceeded) {
		t.Fatalf("upload over the cap = %v, want ErrUploadQuotaExceeded", err)
	}
	// Another account is not affected by the first one's unattached files.
	if err := s.EnsureUploadQuota(ctx, "bob:local", 1<<20); err != nil {
		t.Fatalf("a different user must keep their own quota: %v", err)
	}
}

func TestDedupFileByHash_UnknownHash(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	check, deduped, err := s.DedupFileByHash(ctx, &FileUpload{
		Hash:         "never-seen",
		MimeType:     "image/png",
		Size:         5,
		OriginalName: "c.png",
		Uploader:     "alice:local",
	})
	if err != nil {
		t.Fatal(err)
	}
	if deduped {
		t.Fatal("expected NOT deduped for unknown hash")
	}
	if check.File != nil {
		t.Fatalf("expected nil file, got %+v", check.File)
	}
}

// A file id that leaked from a chat must not become a way back into it: only
// the uploader may attach the file to a message.
func TestResolveMessageFiles_DropsFilesTheSenderDoesNotOwn(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	owned, err := s.store.SaveFile(ctx, "hash-1", "image/png", 10, "a.png", "20060102/one", "alice:local")
	if err != nil {
		t.Fatal(err)
	}

	foreign, err := s.store.SaveFile(ctx, "hash-2", "image/png", 10, "b.png", "20060102/two", "bob:local")
	if err != nil {
		t.Fatal(err)
	}

	got := s.ResolveMessageFiles(ctx, "alice:local", []string{owned.ID, foreign.ID, "missing"}, nil)
	if len(got) != 1 || got[0] != owned.ID {
		t.Fatalf("expected only the owned file, got %v", got)
	}
}

// A content hash is resolved inside the sender's own files: the server already
// holding the content must not hand it over to somebody else.
func TestResolveMessageFiles_HashIsScopedToTheOwner(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	if _, err := s.store.SaveFile(ctx, "hash-1", "image/png", 10, "a.png", "20060102/one", "bob:local"); err != nil {
		t.Fatal(err)
	}

	if got := s.ResolveMessageFiles(ctx, "alice:local", nil, []string{"hash-1"}); len(got) != 0 {
		t.Fatalf("expected the foreign hash to be dropped, got %v", got)
	}

	owned, err := s.store.SaveFile(ctx, "hash-2", "image/png", 10, "c.png", "20060102/three", "alice:local")
	if err != nil {
		t.Fatal(err)
	}

	got := s.ResolveMessageFiles(ctx, "alice:local", nil, []string{"hash-2"})
	if len(got) != 1 || got[0] != owned.ID {
		t.Fatalf("expected the owned hash to resolve, got %v", got)
	}
}

// The uploader keeps access to their own file; a file of another user stays
// unreachable.
func TestUserCanAccessFile_UploaderKeepsAccess(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	file, err := s.store.SaveFile(ctx, "hash-1", "image/png", 10, "a.png", "20060102/one", "alice:local")
	if err != nil {
		t.Fatal(err)
	}

	if !s.UserCanAccessFile(ctx, "alice:local", file.ID) {
		t.Fatal("expected the uploader to keep access")
	}

	if s.UserCanAccessFile(ctx, "bob:local", file.ID) {
		t.Fatal("expected another user to be refused")
	}
}

func countFiles(t *testing.T, s *Service, hash string) int {
	t.Helper()

	var n int64
	if err := s.store.DB().Model(&model.File{}).Where("hash = ?", hash).Count(&n).Error; err != nil {
		t.Fatal(err)
	}

	return int(n)
}

// A dedup-hit that would create a new record for the caller must respect
// the quota too: the record counts toward the caller's unattached bytes
// just like a fresh upload.
func TestDedupHitRespectsQuota(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	// Somebody else's bytes for the same content, still on disk.
	existing, err := s.store.SaveFile(ctx, "shared-hash", "image/png", 10, "shared.png", "20060102/shared", "bob:local")
	if err != nil {
		t.Fatal(err)
	}
	storeBlob(t, s, existing.StoragePath)

	// Alice's quota is already exhausted by her own unattached upload.
	if _, err := s.store.SaveFile(ctx, "prefill-hash", "video/mp4", maxUnattachedFileBytes, "prefill.mp4", "20060102/prefill", "alice:local"); err != nil {
		t.Fatal(err)
	}

	_, deduped, err := s.DedupFileByHash(ctx, &FileUpload{
		Hash:         "shared-hash",
		MimeType:     "image/png",
		Size:         10,
		OriginalName: "copy.png",
		Uploader:     "alice:local",
	})
	if !errors.Is(err, ErrUploadQuotaExceeded) {
		t.Fatalf("dedup-hit over the cap = %v (deduped=%v), want ErrUploadQuotaExceeded", err, deduped)
	}
	if deduped {
		t.Fatal("a quota-rejected dedup-hit must not report deduped")
	}
	if count := countFiles(t, s, "shared-hash"); count != 1 {
		t.Fatalf("quota rejection must not create a new record, got %d", count)
	}
}

// Two uploads racing past a nearly-exhausted quota must not both succeed:
// each fits on its own, together they exceed the cap, so exactly one must
// get ErrUploadQuotaExceeded. Mirrors the production path (quota fast-path,
// dedup-miss, direct store insert); the fix moves the final insert under
// fileMu via CreateUploadedFile.
func TestParallelUploadsRespectQuota(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	uploader := "alice:local"

	// Single-pool SQLite: ":memory:" is private per connection, so
	// concurrent goroutines would otherwise see different (empty) databases.
	sqlDB, err := s.store.DB().DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)

	const prefillSize = int64(400 << 20)
	const uploadSize = int64(100 << 20)

	if _, err := s.store.SaveFile(ctx, "prefill-hash", "video/mp4", prefillSize, "prefill.mp4", "20060102/prefill", uploader); err != nil {
		t.Fatal(err)
	}

	// Sanity: each upload fits into the remaining quota on its own.
	if err := s.EnsureUploadQuota(ctx, uploader, uploadSize); err != nil {
		t.Fatalf("a single upload must fit the remaining quota: %v", err)
	}

	type outcome struct {
		file *model.File
		err  error
	}
	results := make([]outcome, 2)
	checked := make(chan struct{}, 2)
	release := make(chan struct{})
	var wg sync.WaitGroup
	for i := range 2 {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			hash := fmt.Sprintf("parallel-hash-%d", i)
			name := fmt.Sprintf("parallel-%d.mp4", i)
			path := fmt.Sprintf("20060102/parallel-%d", i)

			// Fast-path quota check, like the transport does before staging.
			if err := s.EnsureUploadQuota(ctx, uploader, uploadSize); err != nil {
				results[i].err = err
				checked <- struct{}{}
				return
			}
			checked <- struct{}{}
			// Wait until both uploads passed the fast-path check: without
			// an in-mutex recheck both proceed to insert.
			<-release

			check, deduped, err := s.DedupFileByHash(ctx, &FileUpload{
				Hash:         hash,
				MimeType:     "video/mp4",
				Size:         uploadSize,
				OriginalName: name,
				Uploader:     uploader,
			})
			if err != nil {
				results[i].err = err
				return
			}
			if deduped {
				results[i].file = check.File
				return
			}
			// Final insert, like the transport does after staging: it must
			// recheck the quota under fileMu.
			saved, err := s.CreateUploadedFile(ctx, hash, "video/mp4", uploadSize, name, path, uploader, false)
			if err != nil {
				results[i].err = err
				return
			}
			results[i].file = saved
		}(i)
	}

	for range 2 {
		<-checked
	}
	close(release)
	wg.Wait()

	var successes, quotaErrs int
	for _, r := range results {
		switch {
		case r.err == nil:
			successes++
		case errors.Is(r.err, ErrUploadQuotaExceeded):
			quotaErrs++
		default:
			t.Fatalf("unexpected upload error: %v", r.err)
		}
	}
	if successes != 1 || quotaErrs != 1 {
		t.Fatalf("expected exactly one success and one quota error, got %d successes and %d quota errors", successes, quotaErrs)
	}
}

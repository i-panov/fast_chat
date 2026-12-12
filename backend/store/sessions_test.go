package store

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"fast_chat/model"
)

// trimStormLimit is the MaxSessionsPerUser cap the trim storm tests hold.
const trimStormLimit = 4

func newSessionTestStore(t *testing.T) *Store {
	t.Helper()
	return newTestStore(t)
}

// createTestUserWithoutSessions drops the legacy session CreateUser now writes,
// for tests that manage session rows themselves.
func createTestUserWithoutSessions(t *testing.T, s *Store, nick string) *model.User {
	t.Helper()

	user := createTestUser(t, s, nick)
	if err := s.DB().Where("user_id = ?", user.ID).Delete(&model.Session{}).Error; err != nil {
		t.Fatal(err)
	}

	return user
}

func TestCreateUserWithSessionReturnsWorkingToken(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()

	user, sess, token, err := s.CreateUserWithSession(ctx, "bob@test.local", "bob", "Bob", "test", "dev-1", "Chrome", "ua", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if user.ID != "bob:test" {
		t.Fatalf("user ID = %s", user.ID)
	}
	if sess.UserID != user.ID || sess.DeviceID != "dev-1" {
		t.Fatalf("session = %+v", sess)
	}
	if _, gotUser, ok := s.GetSessionByToken(ctx, token); !ok || gotUser.ID != user.ID {
		t.Fatal("token must resolve to the new user")
	}
}

func TestCreateSessionTwiceSameDeviceReplacesToken(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()
	user := createTestUser(t, s, "alice")

	first, firstToken, err := s.CreateSession(ctx, user.ID, "dev-1", "Chrome", "ua", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	second, secondToken, err := s.CreateSession(ctx, user.ID, "dev-1", "Chrome", "ua", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	if first.ID != second.ID {
		t.Fatalf("same device must reuse the session row: %s != %s", first.ID, second.ID)
	}
	if firstToken == secondToken {
		t.Fatal("token must rotate")
	}
	if _, _, ok := s.GetSessionByToken(ctx, firstToken); ok {
		t.Fatal("old token must stop working")
	}
	if _, _, ok := s.GetSessionByToken(ctx, secondToken); !ok {
		t.Fatal("new token must work")
	}
}

func TestCreateSessionRevivesRevokedDevice(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()
	user := createTestUser(t, s, "alice")

	first, _, err := s.CreateSession(ctx, user.ID, "dev-1", "Chrome", "ua", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.RevokeSession(ctx, user.ID, first.ID); err != nil {
		t.Fatal(err)
	}

	second, token, err := s.CreateSession(ctx, user.ID, "dev-1", "Chrome", "ua", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if second.ID != first.ID {
		t.Fatalf("login on a logged-out device must reuse the row: %s != %s", first.ID, second.ID)
	}
	if second.RevokedAt != nil {
		t.Fatal("relogin must clear revoked_at")
	}
	if _, _, ok := s.GetSessionByToken(ctx, token); !ok {
		t.Fatal("token of the revived session must work")
	}
}

func TestCreateSessionForAnotherDeviceKeepsFirstSession(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()
	user := createTestUser(t, s, "alice")

	_, firstToken, err := s.CreateSession(ctx, user.ID, "dev-1", "Chrome", "ua", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.CreateSession(ctx, user.ID, "dev-2", "Phone", "ua", time.Hour); err != nil {
		t.Fatal(err)
	}

	if _, _, ok := s.GetSessionByToken(ctx, firstToken); !ok {
		t.Fatal("login on a second device must not invalidate the first session")
	}
}

func TestRevokeSessionOnlyRevokesOne(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()
	user := createTestUser(t, s, "alice")

	first, firstToken, _ := s.CreateSession(ctx, user.ID, "dev-1", "Chrome", "ua", time.Hour)
	_, secondToken, _ := s.CreateSession(ctx, user.ID, "dev-2", "Phone", "ua", time.Hour)

	if err := s.RevokeSession(ctx, user.ID, first.ID); err != nil {
		t.Fatal(err)
	}
	if _, _, ok := s.GetSessionByToken(ctx, firstToken); ok {
		t.Fatal("revoked session must not authenticate")
	}
	if _, _, ok := s.GetSessionByToken(ctx, secondToken); !ok {
		t.Fatal("other session must survive")
	}
}

func TestGetSessionByTokenReportsStorageFailures(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()

	if _, _, err := s.GetSessionByTokenE(ctx, "nope"); !errors.Is(err, ErrSessionNotFound) {
		t.Fatalf("unknown token = %v, want ErrSessionNotFound", err)
	}

	user := createTestUser(t, s, "alice")
	_, token, err := s.CreateSession(ctx, user.ID, "dev-1", "Chrome", "ua", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.GetSessionByTokenE(ctx, token); err != nil {
		t.Fatalf("live token = %v, want no error", err)
	}

	// A closed database is an outage, not an invalid token: the client must
	// not be told to drop its credentials.
	s.Close()

	if _, _, err := s.GetSessionByTokenE(ctx, token); err == nil || errors.Is(err, ErrSessionNotFound) {
		t.Fatalf("storage failure = %v, want a real error", err)
	}
}

func TestRefreshSessionRotatesOnlyOne(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()
	user := createTestUser(t, s, "alice")

	first, firstToken, _ := s.CreateSession(ctx, user.ID, "dev-1", "Chrome", "ua", time.Hour)
	_, secondToken, _ := s.CreateSession(ctx, user.ID, "dev-2", "Phone", "ua", time.Hour)

	_, newFirstToken, err := s.RefreshSession(ctx, first.ID, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	// The replaced token stays usable during the grace window: another tab of
	// the same device may still be sending requests with it.
	if _, _, ok := s.GetSessionByToken(ctx, firstToken); !ok {
		t.Error("the replaced token must stay valid during the grace window")
	}
	if _, _, ok := s.GetSessionByToken(ctx, newFirstToken); !ok {
		t.Error("new first token must work")
	}
	if _, _, ok := s.GetSessionByToken(ctx, secondToken); !ok {
		t.Error("second session must survive")
	}

	// Once the window closes the replaced token is dead.
	past := time.Now().Add(-time.Minute).UTC()
	if err := s.db.Model(&model.Session{}).Where("id = ?", first.ID).
		Update("prev_expires_at", past).Error; err != nil {
		t.Fatal(err)
	}
	if _, _, ok := s.GetSessionByToken(ctx, firstToken); ok {
		t.Error("the replaced token must expire with the grace window")
	}
}

func TestRefreshSessionConcurrentTabsUseOneToken(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()

	// The in-memory database is per connection: keep the pool at one
	// connection so every goroutine sees the same schema. The rotation cache
	// is what makes the concurrent case correct, and it is checked before the
	// transaction, so the two calls still interleave as they do in production.
	sqlDB, err := s.db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)

	user := createTestUser(t, s, "alice")

	session, firstToken, _ := s.CreateSession(ctx, user.ID, "dev-1", "Chrome", "ua", time.Hour)

	// Two tabs of one device fire refresh-token at the same moment.
	const tabs = 2

	var (
		wg     sync.WaitGroup
		tokens = make([]string, tabs)
		errs   = make(chan error, tabs)
	)

	for i := range tabs {
		wg.Go(func() {
			_, token, err := s.RefreshSession(ctx, session.ID, time.Hour)
			if err != nil {
				errs <- err

				return
			}
			tokens[i] = token
		})
	}
	wg.Wait()
	close(errs)

	for err := range errs {
		t.Fatalf("refresh failed: %v", err)
	}

	// Whatever interleaving happened, no tab may be left with a dead token:
	// that is the silent logout this test guards against.
	for _, token := range tokens {
		if token == "" {
			t.Fatal("both refreshes must return a token")
		}
		if _, _, ok := s.GetSessionByToken(ctx, token); !ok {
			t.Fatalf("token %q was dead on arrival", token)
		}
	}
	if tokens[0] == firstToken {
		t.Fatal("the refresh must rotate the token")
	}

	// A refresh inside the window reuses the token of the last rotation
	// instead of minting a second one.
	_, again, err := s.RefreshSession(ctx, session.ID, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, ok := s.GetSessionByToken(ctx, again); !ok {
		t.Fatal("the reissued token must work")
	}

	// After the window the rotation happens again.
	s.refreshMu.Lock()
	for id, cached := range s.lastRotations {
		cached.rotatedAt = time.Now().Add(-2 * sessionRotateGrace)
		s.lastRotations[id] = cached
	}
	s.refreshMu.Unlock()

	_, nextToken, err := s.RefreshSession(ctx, session.ID, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if nextToken == again {
		t.Fatal("an expired grace window must rotate the token again")
	}
	if _, _, ok := s.GetSessionByToken(ctx, nextToken); !ok {
		t.Fatal("the newly rotated token must work")
	}
}

func TestListSessionsExcludesRevoked(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()
	user := createTestUserWithoutSessions(t, s, "alice")

	first, _, _ := s.CreateSession(ctx, user.ID, "dev-1", "Chrome", "ua", time.Hour)
	if _, _, err := s.CreateSession(ctx, user.ID, "dev-2", "Phone", "ua", time.Hour); err != nil {
		t.Fatal(err)
	}
	if err := s.RevokeSession(ctx, user.ID, first.ID); err != nil {
		t.Fatal(err)
	}

	sessions, err := s.ListSessions(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(sessions) != 1 || sessions[0].DeviceID != "dev-2" {
		t.Fatalf("sessions = %+v, want only dev-2", sessions)
	}
}

func TestGetSessionByIDKeepsRevokedSessionVisible(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()
	user := createTestUser(t, s, "alice")

	session, _, err := s.CreateSession(ctx, user.ID, "dev-1", "Chrome", "ua", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.RevokeSession(ctx, user.ID, session.ID); err != nil {
		t.Fatal(err)
	}

	got, ok := s.GetSessionByID(ctx, session.ID)
	if !ok {
		t.Fatal("revoked session must still be found by id")
	}
	if got.RevokedAt == nil {
		t.Fatal("revoked session must carry revoked_at")
	}

	if _, ok := s.GetSessionByID(ctx, "missing"); ok {
		t.Fatal("unknown session must not be found")
	}
}

func TestRevokeAllSessionsRevokesEveryDevice(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()
	user := createTestUserWithoutSessions(t, s, "alice")

	_, firstToken, _ := s.CreateSession(ctx, user.ID, "dev-1", "Chrome", "ua", time.Hour)
	_, secondToken, _ := s.CreateSession(ctx, user.ID, "dev-2", "Phone", "ua", time.Hour)

	revoked, err := s.RevokeAllSessions(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if revoked != 2 {
		t.Fatalf("revoked = %d, want 2", revoked)
	}
	if _, _, ok := s.GetSessionByToken(ctx, firstToken); ok {
		t.Fatal("first session must be revoked")
	}
	if _, _, ok := s.GetSessionByToken(ctx, secondToken); ok {
		t.Fatal("second session must be revoked")
	}

	revoked, err = s.RevokeAllSessions(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if revoked != 0 {
		t.Fatalf("second revoke = %d, want 0", revoked)
	}
}

func TestTrimSessionsRevokesOldestAndKeepsGivenSession(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()
	user := createTestUserWithoutSessions(t, s, "alice")

	oldest, _, _ := s.CreateSession(ctx, user.ID, "dev-1", "Chrome", "ua", time.Hour)
	middle, _, _ := s.CreateSession(ctx, user.ID, "dev-2", "Phone", "ua", time.Hour)
	newest, _, _ := s.CreateSession(ctx, user.ID, "dev-3", "Tablet", "ua", time.Hour)

	base := time.Now().UTC().Add(-time.Hour)
	for i, session := range []*model.Session{oldest, middle, newest} {
		if err := s.DB().Model(&model.Session{}).Where("id = ?", session.ID).
			Update("last_seen_at", base.Add(time.Duration(i)*time.Minute)).Error; err != nil {
			t.Fatal(err)
		}
	}

	revoked, err := s.TrimSessions(ctx, user.ID, 2, newest.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(revoked) != 1 || revoked[0] != oldest.ID {
		t.Fatalf("revoked = %v, want only %s", revoked, oldest.ID)
	}

	sessions, err := s.ListSessions(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(sessions) != 2 {
		t.Fatalf("active sessions = %d, want 2", len(sessions))
	}

	// keepID is never revoked even when it is the oldest active session, so
	// the next-oldest session pays the price instead.
	if _, err := s.TrimSessions(ctx, user.ID, 1, middle.ID); err != nil {
		t.Fatal(err)
	}
	if got, ok := s.GetSessionByID(ctx, middle.ID); !ok || got.RevokedAt != nil {
		t.Fatal("keepID session must survive trimming")
	}
	if got, ok := s.GetSessionByID(ctx, newest.ID); !ok || got.RevokedAt == nil {
		t.Fatal("trimming must revoke another session when keepID is skipped")
	}
}

func TestDeleteOldSessionsRemovesOnlyStaleRows(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()
	user := createTestUserWithoutSessions(t, s, "alice")

	longAgo := time.Now().UTC().Add(-48 * time.Hour)
	cutoff := time.Now().UTC().Add(-24 * time.Hour)

	stale := []model.Session{
		{
			ID:         GenerateID(),
			UserID:     user.ID,
			DeviceID:   "expired-long-ago",
			TokenHash:  hashToken("expired-long-ago"),
			CreatedAt:  longAgo,
			LastSeenAt: longAgo,
			ExpiresAt:  longAgo.Add(time.Hour),
		},
		{
			ID:         GenerateID(),
			UserID:     user.ID,
			DeviceID:   "revoked-long-ago",
			TokenHash:  hashToken("revoked-long-ago"),
			CreatedAt:  longAgo,
			LastSeenAt: longAgo,
			ExpiresAt:  longAgo.Add(time.Hour),
			RevokedAt:  &longAgo,
		},
	}
	fresh := []model.Session{
		{
			ID:         GenerateID(),
			UserID:     user.ID,
			DeviceID:   "active",
			TokenHash:  hashToken("active"),
			CreatedAt:  cutoff,
			LastSeenAt: cutoff,
			ExpiresAt:  cutoff.Add(24 * time.Hour),
		},
		{
			ID:         GenerateID(),
			UserID:     user.ID,
			DeviceID:   "revoked-recently",
			TokenHash:  hashToken("revoked-recently"),
			CreatedAt:  cutoff,
			LastSeenAt: cutoff,
			ExpiresAt:  cutoff.Add(24 * time.Hour),
			RevokedAt:  &cutoff,
		},
	}

	rows := make([]model.Session, 0, len(stale)+len(fresh))
	rows = append(rows, stale...)
	rows = append(rows, fresh...)
	for i := range rows {
		if err := s.DB().Create(&rows[i]).Error; err != nil {
			t.Fatal(err)
		}
	}

	deleted, err := s.DeleteOldSessions(ctx, cutoff)
	if err != nil {
		t.Fatal(err)
	}
	if deleted != 2 {
		t.Fatalf("deleted = %d, want 2", deleted)
	}

	var count int64
	if err := s.DB().Model(&model.Session{}).Where("user_id = ?", user.ID).Count(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("remaining sessions = %d, want 2", count)
	}
}

func TestCreateSessionTruncatesFieldsOnRuneBoundary(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()
	user := createTestUser(t, s, "alice")

	// 40 two-byte runes = 80 bytes: a naive 64-byte cut would split rune 32.
	name := strings.Repeat("\u044f", 40)
	agent := strings.Repeat("\u044f", 300) // 600 bytes.

	session, _, err := s.CreateSession(ctx, user.ID, "dev-1", name, agent, time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	if len(session.DeviceName) > 64 || !utf8.ValidString(session.DeviceName) {
		t.Fatalf("device name %q is longer than 64 bytes or invalid UTF-8", session.DeviceName)
	}
	if len(session.UserAgent) > 512 || !utf8.ValidString(session.UserAgent) {
		t.Fatalf("user agent is longer than 512 bytes or invalid UTF-8 (len=%d)", len(session.UserAgent))
	}
}

func TestTouchSessionAdvancesStaleTimestampOnly(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()
	user := createTestUser(t, s, "alice")

	session, _, err := s.CreateSession(ctx, user.ID, "dev-1", "Chrome", "ua", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	stale := time.Now().UTC().Add(-time.Hour)
	if err := s.DB().Model(&model.Session{}).Where("id = ?", session.ID).
		Update("last_seen_at", stale).Error; err != nil {
		t.Fatal(err)
	}

	touchAt := time.Now().UTC()
	if err := s.TouchSession(ctx, session.ID, touchAt); err != nil {
		t.Fatal(err)
	}

	got, ok := s.GetSessionByID(ctx, session.ID)
	if !ok {
		t.Fatal("session missing")
	}
	if !got.LastSeenAt.Equal(touchAt) {
		t.Fatalf("last_seen_at = %v, want %v", got.LastSeenAt, touchAt)
	}

	// A fresh timestamp is inside the throttle window: the second touch must
	// not rewrite the row.
	next := touchAt.Add(time.Minute)
	if err := s.TouchSession(ctx, session.ID, next); err != nil {
		t.Fatal(err)
	}
	got, ok = s.GetSessionByID(ctx, session.ID)
	if !ok {
		t.Fatal("session missing")
	}
	if !got.LastSeenAt.Equal(touchAt) {
		t.Fatalf("fresh last_seen_at was rewritten: %v, want %v", got.LastSeenAt, touchAt)
	}

	// Once the window has passed the timestamp advances again.
	later := touchAt.Add(sessionTouchInterval + time.Minute)
	if err := s.TouchSession(ctx, session.ID, later); err != nil {
		t.Fatal(err)
	}
	got, ok = s.GetSessionByID(ctx, session.ID)
	if !ok {
		t.Fatal("session missing")
	}
	if !got.LastSeenAt.Equal(later) {
		t.Fatalf("last_seen_at = %v, want %v after the throttle window", got.LastSeenAt, later)
	}
}

func TestGetSessionsByIDs(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()
	user := createTestUser(t, s, "alice")

	first, _, err := s.CreateSession(ctx, user.ID, "dev-1", "Chrome", "ua", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	second, _, err := s.CreateSession(ctx, user.ID, "dev-2", "Phone", "ua", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	got, err := s.GetSessionsByIDs(ctx, []string{first.ID, second.ID, "missing"})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[first.ID].DeviceID != "dev-1" || got[second.ID].DeviceID != "dev-2" {
		t.Fatalf("sessions = %+v", got)
	}
}

func TestDeleteOldSessionsBatches(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()
	user := createTestUser(t, s, "alice")

	now := time.Now().UTC()
	sessions := make([]model.Session, 0, 501)
	for range 501 {
		sessions = append(sessions, model.Session{
			ID:         GenerateID(),
			UserID:     user.ID,
			DeviceID:   "old-" + GenerateID(),
			DeviceName: "old",
			TokenHash:  hashToken(GenerateID()),
			CreatedAt:  now.Add(-2 * time.Hour),
			LastSeenAt: now.Add(-2 * time.Hour),
			ExpiresAt:  now.Add(-time.Hour),
		})
	}
	if err := s.DB().CreateInBatches(&sessions, 100).Error; err != nil {
		t.Fatal(err)
	}

	deleted, err := s.DeleteOldSessions(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	if deleted != 501 {
		t.Fatalf("deleted = %d, want 501", deleted)
	}
}

func TestRevokeSessionDeletesLegacyPushRows(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()
	user := createTestUser(t, s, "alice")
	session, _, ok := s.GetSessionByToken(ctx, user.Token)
	if !ok {
		t.Fatal("legacy session missing")
	}
	if _, err := s.AddPushSubscriptionForSession(ctx, user.ID, "", "https://fcm.googleapis.com/fcm/send/legacy", "p256dh", "auth"); err != nil {
		t.Fatal(err)
	}

	if err := s.RevokeSession(ctx, user.ID, session.ID); err != nil {
		t.Fatal(err)
	}

	var count int64
	if err := s.DB().Model(&model.PushSubscription{}).Where("user_id = ?", user.ID).Count(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("push subscriptions = %d, want 0", count)
	}
}

func TestCreateUserZeroTTLUsesDefault(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()

	user, err := s.CreateUser(ctx, "zero@test.local", "zero", "test", 0)
	if err != nil {
		t.Fatal(err)
	}

	session, _, ok := s.GetSessionByToken(ctx, user.Token)
	if !ok {
		t.Fatal("token must resolve to a session")
	}
	if !session.ExpiresAt.After(time.Now().UTC()) {
		t.Fatalf("session expiry = %v, want a future time", session.ExpiresAt)
	}
}

func TestLastSeenByUserIDsTakesTheNewestSession(t *testing.T) {
	s := newSessionTestStore(t)
	ctx := context.Background()

	user := createTestUserWithoutSessions(t, s, "alice")
	stranger := createTestUserWithoutSessions(t, s, "bob")
	older := time.Now().UTC().Add(-3 * time.Hour).Truncate(time.Second)
	newer := older.Add(2 * time.Hour)

	for _, session := range []model.Session{
		{ID: "s-old", UserID: user.ID, DeviceID: "dev-1", TokenHash: "hash-1", LastSeenAt: older, CreatedAt: older, ExpiresAt: newer.Add(time.Hour)},
		{ID: "s-new", UserID: user.ID, DeviceID: "dev-2", TokenHash: "hash-2", LastSeenAt: newer, CreatedAt: older, ExpiresAt: newer.Add(time.Hour)},
	} {
		if err := s.DB().Create(&session).Error; err != nil {
			t.Fatal(err)
		}
	}

	got := s.LastSeenByUserIDs(ctx, []string{user.ID, stranger.ID})

	if seen, ok := got[user.ID]; !ok || !seen.Equal(newer) {
		t.Fatalf("last seen = %v (ok %v), want %v", seen, ok, newer)
	}
	if _, ok := got[stranger.ID]; ok {
		t.Fatal("a user without sessions must be absent from the map")
	}
}

func TestLastSeenByUserIDsEmptyInput(t *testing.T) {
	s := newSessionTestStore(t)

	got := s.LastSeenByUserIDs(context.Background(), nil)

	if got == nil {
		t.Fatal("empty input must return an empty map, not nil")
	}
	if len(got) != 0 {
		t.Fatalf("empty input returned %d entries", len(got))
	}
}

// TestTrimSessionsConcurrentTrimAndLogin storms TrimSessions and logins at
// the same MaxSessionsPerUser cap: every trim must succeed (a row revoked by
// a concurrent trim is a no-op for the loser, not ErrSessionNotFound), no
// writer may fail with SQLITE_BUSY, exactly the limit newest sessions must
// survive, and no revoked row may be left half-revoked (session revoked but
// its push subscriptions or device row still alive). A second storm pins
// keepID to the oldest session: it must survive while the next-oldest go
// instead. A cancelled trim reports (nil, err) without touching any row,
// and the retry afterwards still converges.
func TestTrimSessionsConcurrentTrimAndLogin(t *testing.T) {
	s, user := newTrimStormStore(t)

	runTrimLoginStorm(t, s, user.ID, "", 8,
		[]string{"trim-login-0", "trim-login-1", "trim-login-2", "trim-login-3"})
	convergeTrim(t, s, user.ID, "")
	assertNewestSurvive(t, s, user.ID)
	assertNoPartialRevokes(t, s, user.ID)

	// Phase 2: the same cap with keepID pinned to the oldest session. It
	// must survive the storm while the next-oldest sessions go instead.
	keepID := oldestActiveSessionID(t, s, user.ID)
	seedTrimSession(t, s, user.ID, "trim-keep-0")
	seedTrimSession(t, s, user.ID, "trim-keep-1")

	// Error branch: a trim that cannot run reports (nil, err) and leaves
	// every row untouched; the storm and the converging trim below are the
	// retry that still converges afterwards.
	assertCancelledTrimRevokesNothing(t, s, user.ID, keepID)

	runTrimLoginStorm(t, s, user.ID, keepID, 4, []string{"trim-keep-login"})
	finalRevoked := convergeTrim(t, s, user.ID, keepID)
	assertKeepIDConverged(t, s, user.ID, keepID, finalRevoked)
}

// newTrimStormStore builds a file-backed store with production pragmas and
// twenty staggered sessions carrying push subscriptions and device rows.
// The in-memory test database is per connection, so concurrent writers
// would not even share a schema there.
func newTrimStormStore(t *testing.T) (*Store, *model.User) {
	t.Helper()

	ctx := context.Background()

	db, err := InitDB(t.Context(), filepath.Join(t.TempDir(), "trim-concurrent.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	s := New(db)
	user := createTestUserWithoutSessions(t, s, "alice")

	// Twenty staggered fixtures: every trim sees a long victim list, so the
	// trims below overlap each other instead of serializing by accident.
	base := time.Now().UTC().Add(-4 * time.Hour)
	for i := range 20 {
		sess, _, err := s.CreateSession(ctx, user.ID, fmt.Sprintf("trim-dev-%02d", i), "Chrome", "ua", 4*time.Hour)
		if err != nil {
			t.Fatal(err)
		}
		if err := s.DB().Model(&model.Session{}).Where("id = ?", sess.ID).
			Update("last_seen_at", base.Add(time.Duration(i)*10*time.Minute)).Error; err != nil {
			t.Fatal(err)
		}
		if _, err := s.AddPushSubscriptionForSession(ctx, user.ID, sess.ID,
			"https://fcm.googleapis.com/fcm/send/trim-"+sess.ID, "p256dh", "auth"); err != nil {
			t.Fatal(err)
		}
		if err := s.UpsertUserDevice(ctx, user.ID, sess.ID, "pk-"+sess.ID); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.AddPushSubscriptionForSession(ctx, user.ID, "",
		"https://fcm.googleapis.com/fcm/send/trim-legacy", "p256dh", "auth"); err != nil {
		t.Fatal(err)
	}

	return s, user
}

// runTrimLoginStorm releases trimmers and logins at once and fails on any
// error, calling out SQLITE_BUSY separately: writers must wait on each
// other, never fail with "database is locked".
func runTrimLoginStorm(t *testing.T, s *Store, userID, keepID string, trimmers int, loginDevices []string) {
	t.Helper()

	ctx := context.Background()

	start := make(chan struct{})
	var wg sync.WaitGroup
	errs := make(chan error, 32)
	for range trimmers {
		wg.Go(func() {
			<-start
			if _, err := s.TrimSessions(ctx, userID, trimStormLimit, keepID); err != nil {
				errs <- err
			}
		})
	}
	for _, dev := range loginDevices {
		wg.Go(func() {
			<-start
			if _, _, err := s.CreateSession(ctx, userID, dev, "Chrome", "ua", 4*time.Hour); err != nil {
				errs <- err
			}
		})
	}
	close(start)
	wg.Wait()
	close(errs)

	var failures []error
	for err := range errs {
		failures = append(failures, err)
	}
	for _, err := range failures {
		msg := strings.ToLower(err.Error())
		if strings.Contains(msg, "database is locked") || strings.Contains(msg, "busy") {
			t.Errorf("concurrent writer hit SQLITE_BUSY: %v", err)
		}
	}
	if len(failures) != 0 {
		t.Fatalf("concurrent trim+login failed with %d errors, first: %v", len(failures), failures[0])
	}
}

// convergeTrim runs one sequential trim over the final state.
func convergeTrim(t *testing.T, s *Store, userID, keepID string) []string {
	t.Helper()

	ctx := context.Background()

	revoked, err := s.TrimSessions(ctx, userID, trimStormLimit, keepID)
	if err != nil {
		t.Fatal(err)
	}

	return revoked
}

// assertNewestSurvive checks that exactly the cap newest sessions are
// active: the logins landed after every fixture, so all of them survive.
func assertNewestSurvive(t *testing.T, s *Store, userID string) {
	t.Helper()

	ctx := context.Background()

	active, err := s.ListSessions(ctx, userID)
	if err != nil {
		t.Fatal(err)
	}
	if len(active) != trimStormLimit {
		t.Fatalf("active sessions = %d, want exactly %d", len(active), trimStormLimit)
	}

	// The survivors must be the newest sessions by last_seen: the logins
	// landed after every fixture, so all of them must be alive.
	var ranked []model.Session
	if err := s.DB().Where("user_id = ?", userID).Order("last_seen_at DESC, id DESC").Find(&ranked).Error; err != nil {
		t.Fatal(err)
	}
	want := make(map[string]bool, trimStormLimit)
	for i := range ranked[:trimStormLimit] {
		want[ranked[i].ID] = true
	}
	for i := range active {
		if !want[active[i].ID] {
			t.Errorf("session %s (device %s) survived but is not among the %d newest", active[i].ID, active[i].DeviceID, trimStormLimit)
		}
	}
}

// assertNoPartialRevokes checks the atomicity invariant: a revoked row
// never keeps side effects behind. Either the whole revocation (session
// row, push subscriptions, device row) is applied, or nothing is.
func assertNoPartialRevokes(t *testing.T, s *Store, userID string) {
	t.Helper()

	var rows []model.Session
	if err := s.DB().Where("user_id = ?", userID).Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	revoked := 0
	for i := range rows {
		if rows[i].RevokedAt == nil {
			continue
		}
		revoked++
		var left int64
		if err := s.DB().Model(&model.PushSubscription{}).
			Where("user_id = ? AND session_id = ?", userID, rows[i].ID).
			Count(&left).Error; err != nil {
			t.Fatal(err)
		}
		if left != 0 {
			t.Errorf("session %s is revoked but keeps %d push subscriptions", rows[i].ID, left)
		}
		var dev model.UserDevice
		if err := s.DB().First(&dev, "id = ? AND user_id = ?", rows[i].ID, userID).Error; err == nil {
			if dev.RevokedAt == nil {
				t.Errorf("session %s is revoked but its device row is still alive", rows[i].ID)
			}
		}
	}
	if revoked == 0 {
		t.Fatal("the storm revoked nothing, the test did not exercise the trim")
	}
	var legacy int64
	if err := s.DB().Model(&model.PushSubscription{}).
		Where("user_id = ? AND session_id = ''", userID).
		Count(&legacy).Error; err != nil {
		t.Fatal(err)
	}
	if legacy != 0 {
		t.Errorf("legacy push subscriptions = %d, want 0: every revocation wipes them", legacy)
	}
}

// oldestActiveSessionID returns the session the next trim would revoke
// first: the keepID candidate for the pinned phase.
func oldestActiveSessionID(t *testing.T, s *Store, userID string) string {
	t.Helper()

	var oldest model.Session
	if err := s.DB().Where("user_id = ? AND revoked_at IS NULL AND expires_at > ?", userID, time.Now().UTC()).
		Order("last_seen_at ASC, id ASC").First(&oldest).Error; err != nil {
		t.Fatal(err)
	}

	return oldest.ID
}

// seedTrimSession logs in one more device to push the user over the cap.
func seedTrimSession(t *testing.T, s *Store, userID, deviceID string) {
	t.Helper()

	ctx := context.Background()

	if _, _, err := s.CreateSession(ctx, userID, deviceID, "Chrome", "ua", 4*time.Hour); err != nil {
		t.Fatal(err)
	}
}

// assertCancelledTrimRevokesNothing fails a trim with a cancelled context
// and checks it reports (nil, err) without touching any row.
func assertCancelledTrimRevokesNothing(t *testing.T, s *Store, userID, keepID string) {
	t.Helper()

	ctx := context.Background()

	var beforeRevoked []string
	if err := s.DB().Model(&model.Session{}).
		Where("user_id = ? AND revoked_at IS NOT NULL", userID).
		Pluck("id", &beforeRevoked).Error; err != nil {
		t.Fatal(err)
	}
	beforeActive, err := s.ListSessions(ctx, userID)
	if err != nil {
		t.Fatal(err)
	}
	if len(beforeActive) <= trimStormLimit {
		t.Fatalf("keepID setup left %d active sessions, want over the %d cap", len(beforeActive), trimStormLimit)
	}
	cancelCtx, cancel := context.WithCancel(ctx)
	cancel()
	revokedIDs, err := s.TrimSessions(cancelCtx, userID, trimStormLimit, keepID)
	if err == nil {
		t.Fatal("a trim with a cancelled context must fail")
	}
	if len(revokedIDs) != 0 {
		t.Fatalf("failed trim returned %d revocations, want none", len(revokedIDs))
	}
	afterActive, err := s.ListSessions(ctx, userID)
	if err != nil {
		t.Fatal(err)
	}
	if len(afterActive) != len(beforeActive) {
		t.Fatalf("active sessions = %d after a failed trim, want %d: nothing may be revoked", len(afterActive), len(beforeActive))
	}
	var afterRevoked []string
	if err := s.DB().Model(&model.Session{}).
		Where("user_id = ? AND revoked_at IS NOT NULL", userID).
		Pluck("id", &afterRevoked).Error; err != nil {
		t.Fatal(err)
	}
	beforeSet := make(map[string]bool, len(beforeRevoked))
	for _, id := range beforeRevoked {
		beforeSet[id] = true
	}
	for _, id := range afterRevoked {
		if !beforeSet[id] {
			t.Errorf("session %s was revoked by a trim that reported failure", id)
		}
	}
	if len(afterRevoked) != len(beforeRevoked) {
		t.Errorf("revoked sessions = %d after a failed trim, want %d", len(afterRevoked), len(beforeRevoked))
	}
}

// assertKeepIDConverged checks the retry converges to the cap with keepID
// alive: every surviving non-keep session is newer (by last_seen_at, then
// id) than every revoked one — keepID is the only row allowed to survive
// while older rows are gone.
func assertKeepIDConverged(t *testing.T, s *Store, userID, keepID string, finalRevoked []string) {
	t.Helper()

	ctx := context.Background()

	for _, id := range finalRevoked {
		if id == keepID {
			t.Fatalf("converging trim revoked keepID %s", keepID)
		}
	}
	got, ok := s.GetSessionByID(ctx, keepID)
	if !ok || got.RevokedAt != nil {
		t.Fatal("keepID session must survive the storm and the converging trim")
	}
	final, err := s.ListSessions(ctx, userID)
	if err != nil {
		t.Fatal(err)
	}
	if len(final) != trimStormLimit {
		t.Fatalf("active sessions = %d, want exactly %d", len(final), trimStormLimit)
	}

	// Ordering property: every surviving non-keep session is newer (by
	// last_seen_at, then id) than every revoked one — keepID is the only
	// row allowed to survive while older rows are gone.
	var all []model.Session
	if err := s.DB().Where("user_id = ?", userID).Find(&all).Error; err != nil {
		t.Fatal(err)
	}
	newer := func(a, b model.Session) bool {
		if a.LastSeenAt.Equal(b.LastSeenAt) {
			return a.ID > b.ID
		}
		return a.LastSeenAt.After(b.LastSeenAt)
	}
	for i := range all {
		if all[i].RevokedAt != nil || all[i].ID == keepID {
			continue
		}
		for j := range all {
			if all[j].RevokedAt == nil {
				continue
			}
			if !newer(all[i], all[j]) {
				t.Errorf("session %s (device %s) survived while older-or-equal revoked %s is gone", all[i].ID, all[i].DeviceID, all[j].ID)
			}
		}
	}
}

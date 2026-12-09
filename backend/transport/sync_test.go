package transport

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// TestSyncPageLimit pins the transport-level page clamp: an unset or
// non-positive limit falls back to the default page, a huge limit is capped
// at the maximum so one request cannot ask for everything.
func TestSyncPageLimit(t *testing.T) {
	cases := []struct {
		name  string
		limit int
		want  int
	}{
		{"unset defaults", 0, syncDefaultPageLimit},
		{"negative defaults", -5, syncDefaultPageLimit},
		{"one passes through", 1, 1},
		{"explicit passes through", 10, 10},
		{"default passes through", syncDefaultPageLimit, syncDefaultPageLimit},
		{"max passes through", syncMaxPageLimit, syncMaxPageLimit},
		{"over max is capped", syncMaxPageLimit + 1, syncMaxPageLimit},
		{"huge is capped", 100000, syncMaxPageLimit},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := syncPageLimit(tc.limit); got != tc.want {
				t.Errorf("syncPageLimit(%d) = %d, want %d", tc.limit, got, tc.want)
			}
		})
	}
}

// TestSyncRequiresAuth verifies the catch-up endpoint is authenticated.
func TestSyncRequiresAuth(t *testing.T) {
	ts := newDomainTestServer(t)

	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/sync", "", ""))

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("GET /api/sync without token = %d, want 401: %s", rec.Code, rec.Body.String())
	}
}

// TestSyncInvalidSinceIsBadRequest verifies a malformed cursor is a client
// error (400), not an internal failure (500): the cursor is validated in the
// transport before it reaches the store.
func TestSyncInvalidSinceIsBadRequest(t *testing.T) {
	ts := newDomainTestServer(t)
	alice := createTestUser(t, ts.Store)

	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/sync?since=not-a-timestamp", alice.Token, ""))

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("GET /api/sync?since=invalid = %d, want 400: %s", rec.Code, rec.Body.String())
	}
}

// TestSyncOK exercises the happy paths with limit variations and checks the
// response shape: the full chat list, the delta lists, and the cursor echo
// (nextSince/nextSinceId travel together and are empty when the delta fits
// in one page).
func TestSyncOK(t *testing.T) {
	cases := []struct {
		name  string
		query string
	}{
		{"default limit", ""},
		{"explicit limit", "?limit=10"},
		{"over-max limit is clamped", "?limit=5000"},
		{"explicit cursor", "?since=2026-01-01T00:00:00Z"},
		{"cursor and over-max limit", "?since=2026-01-01T00:00:00Z&limit=5000"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ts := newDomainTestServer(t)
			alice := createTestUser(t, ts.Store)

			rec := httptest.NewRecorder()
			ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/sync"+tc.query, alice.Token, ""))

			if rec.Code != http.StatusOK {
				t.Fatalf("GET /api/sync%s = %d, want 200: %s", tc.query, rec.Code, rec.Body.String())
			}

			resp := decodeBody(t, rec)

			if _, ok := resp["serverNow"]; !ok {
				t.Errorf("response has no serverNow: %v", resp)
			}

			for _, key := range []string{"chats", "messages", "threadMessages", "deletedChats", "deletedMessages"} {
				if _, ok := resp[key]; !ok {
					t.Errorf("response has no %q: %v", key, resp)
				}
			}

			// Cursor echo: nextSince and nextSinceId are either both set
			// (more pages) or both empty (delta complete).
			nextSince, _ := resp["nextSince"].(string)
			nextSinceID, _ := resp["nextSinceId"].(string)
			if (nextSince == "") != (nextSinceID == "") {
				t.Errorf("cursor echo mismatch: nextSince=%q nextSinceId=%q", nextSince, nextSinceID)
			}

			// The chat list is complete, not a delta: the self-chat created
			// for a fresh user must be present even without any changes.
			chats, ok := resp["chats"].([]any)
			if !ok || len(chats) == 0 {
				t.Fatalf("expected non-empty chat list with the self-chat: %v", resp["chats"])
			}
		})
	}
}

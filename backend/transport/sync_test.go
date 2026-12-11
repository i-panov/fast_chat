package transport

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"fast_chat/model"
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

// mustNoErr fails the test on unexpected errors: the focused tests below
// assert payloads, not plumbing, so every setup error is fatal the same way.
func mustNoErr(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// seedSyncReactionRead builds two users, a 1-1 chat and one message carrying
// two 👍 reactions (alice plus bob) and bob's read receipt: the minimal
// state exercising both new delta lists.
func seedSyncReactionRead(t *testing.T) (*domainTestServer, *model.User, *model.User, *model.Chat, *model.Message) {
	t.Helper()
	ts := newDomainTestServer(t)
	ctx := context.Background()
	alice := createTestUser(t, ts.Store)
	bob, err := ts.Store.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	mustNoErr(t, err)
	chat, err := ts.Store.CreateChat(ctx, alice.ID, bob.ID, "")
	mustNoErr(t, err)
	msg, _, err := ts.Store.AddMessage(ctx, chat.ID, "", bob.ID, "bob", "hello", "", "", nil, false, "")
	mustNoErr(t, err)
	mustNoErr(t, ts.Store.AddMessageReaction(ctx, msg.ID, bob.ID, "👍"))
	mustNoErr(t, ts.Store.AddMessageReaction(ctx, msg.ID, alice.ID, "👍"))
	mustNoErr(t, ts.Store.MarkMessagesRead(ctx, []string{msg.ID}, bob.ID))
	return ts, alice, bob, chat, msg
}

func getSyncDelta(t *testing.T, ts *domainTestServer, token, query string) map[string]any {
	t.Helper()
	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/sync"+query, token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/sync%s = %d, want 200: %s", query, rec.Code, rec.Body.String())
	}
	return decodeBody(t, rec)
}

// TestSyncReactionUpdatesContract pins the delta contract the offline worker
// mirrors: reactionUpdates carry the authoritative REPLACE aggregate per
// message, with the exact field names.
func TestSyncReactionUpdatesContract(t *testing.T) {
	ts, alice, _, chat, msg := seedSyncReactionRead(t)
	resp := getSyncDelta(t, ts, alice.Token, "?since=1970-01-01T00:00:00Z")

	rus, ok := resp["reactionUpdates"].([]any)
	if !ok || len(rus) != 1 {
		t.Fatalf("reactionUpdates = %v, want 1 row", resp["reactionUpdates"])
	}
	ru, ok := rus[0].(map[string]any)
	if !ok {
		t.Fatalf("reaction update = %#v, want an object", rus[0])
	}
	if ru["messageId"] != msg.ID || ru["chatId"] != chat.ID {
		t.Errorf("reaction update = %v, want message %s in chat %s", ru, msg.ID, chat.ID)
	}
	if _, ok := ru["updatedAt"].(string); !ok {
		t.Errorf("reaction update has no updatedAt: %v", ru)
	}
	aggs, ok := ru["reactions"].([]any)
	if !ok || len(aggs) != 1 {
		t.Fatalf("reactions = %v, want one aggregate", ru["reactions"])
	}
	agg, ok := aggs[0].(map[string]any)
	if !ok {
		t.Fatalf("aggregate = %#v, want an object", aggs[0])
	}
	if agg["emoji"] != "👍" || agg["count"] != float64(2) || agg["me"] != true {
		t.Errorf("aggregate = %v, want 👍 x2 with me=true for alice", agg)
	}
}

// TestSyncReactionFullRemovalEmitsEmptyArray pins the tombstone-free
// REPLACE contract on the wire: a fully unreacted message still arrives,
// with "reactions" present as [] (the field deliberately lacks omitempty).
func TestSyncReactionFullRemovalEmitsEmptyArray(t *testing.T) {
	ts, alice, bob, _, msg := seedSyncReactionRead(t)
	ctx := context.Background()
	mustNoErr(t, ts.Store.RemoveMessageReaction(ctx, msg.ID, bob.ID, "👍"))
	mustNoErr(t, ts.Store.RemoveMessageReaction(ctx, msg.ID, alice.ID, "👍"))

	resp := getSyncDelta(t, ts, alice.Token, "?since=1970-01-01T00:00:00Z")
	rus, ok := resp["reactionUpdates"].([]any)
	if !ok || len(rus) != 1 {
		t.Fatalf("reactionUpdates = %v, want 1 row", resp["reactionUpdates"])
	}
	ru, ok := rus[0].(map[string]any)
	if !ok {
		t.Fatalf("reaction update = %#v, want an object", rus[0])
	}
	aggs, ok := ru["reactions"].([]any)
	if !ok {
		t.Fatalf("reactions = %#v, want a present (possibly empty) array", ru["reactions"])
	}
	if len(aggs) != 0 {
		t.Fatalf("reactions = %v, want empty array after full removal", ru["reactions"])
	}
}

// TestSyncReadUpdatesContract pins the read side of the same contract:
// readUpdates carry the receipts with the exact field names.
func TestSyncReadUpdatesContract(t *testing.T) {
	ts, alice, bob, chat, msg := seedSyncReactionRead(t)
	resp := getSyncDelta(t, ts, alice.Token, "?since=1970-01-01T00:00:00Z")

	rds, ok := resp["readUpdates"].([]any)
	if !ok || len(rds) != 1 {
		t.Fatalf("readUpdates = %v, want 1 row", resp["readUpdates"])
	}
	rd, ok := rds[0].(map[string]any)
	if !ok {
		t.Fatalf("read update = %#v, want an object", rds[0])
	}
	if rd["messageId"] != msg.ID || rd["chatId"] != chat.ID || rd["userId"] != bob.ID {
		t.Errorf("read update = %v, want bob's receipt on %s", rd, msg.ID)
	}
	if rd["status"] != "read" {
		t.Errorf("read update = %v, want status read", rd)
	}
	if _, ok := rd["readAt"].(string); !ok {
		t.Errorf("read update has no readAt: %v", rd)
	}
}

// TestSyncReactionReadPagination loops the keyset cursor with limit=1: every
// reaction/read update streams and the delta terminates (empty cursor).
func TestSyncReactionReadPagination(t *testing.T) {
	ts := newDomainTestServer(t)
	ctx := context.Background()
	alice := createTestUser(t, ts.Store)
	bob, err := ts.Store.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	chat, err := ts.Store.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	msg, _, err := ts.Store.AddMessage(ctx, chat.ID, "", bob.ID, "bob", "hello", "", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := ts.Store.AddMessageReaction(ctx, msg.ID, bob.ID, "👍"); err != nil {
		t.Fatal(err)
	}
	if err := ts.Store.MarkMessagesRead(ctx, []string{msg.ID}, bob.ID); err != nil {
		t.Fatal(err)
	}

	seenReactions := make(map[string]bool)
	seenReads := make(map[string]bool)
	since, sinceID := "1970-01-01T00:00:00Z", ""
	for range 10 {
		q := url.Values{"since": {since}, "sinceId": {sinceID}, "limit": {"1"}}
		rec := httptest.NewRecorder()
		ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/sync?"+q.Encode(), alice.Token, ""))
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /api/sync = %d, want 200: %s", rec.Code, rec.Body.String())
		}
		resp := decodeBody(t, rec)

		for _, raw := range respList(resp, "reactionUpdates") {
			m, ok := raw.(map[string]any)
			if !ok {
				t.Fatalf("reaction update = %#v, want an object", raw)
			}
			if id, ok := m["messageId"].(string); ok {
				seenReactions[id] = true
			}
		}
		for _, raw := range respList(resp, "readUpdates") {
			m, ok := raw.(map[string]any)
			if !ok {
				t.Fatalf("read update = %#v, want an object", raw)
			}
			id, _ := m["messageId"].(string)
			uid, _ := m["userId"].(string)
			if id != "" && uid != "" {
				seenReads[id+"|"+uid] = true
			}
		}

		nextSince, _ := resp["nextSince"].(string)
		nextSinceID, _ := resp["nextSinceId"].(string)
		if (nextSince == "") != (nextSinceID == "") {
			t.Fatalf("cursor echo mismatch: nextSince=%q nextSinceId=%q", nextSince, nextSinceID)
		}
		if nextSince == "" {
			if !seenReactions[msg.ID] {
				t.Fatalf("paged delta never delivered the reaction update")
			}
			if !seenReads[msg.ID+"|"+bob.ID] {
				t.Fatalf("paged delta never delivered the read update")
			}
			return
		}
		since, sinceID = nextSince, nextSinceID
	}
	t.Fatal("paging did not terminate within 10 pages")
}

// respList reads an optional delta list: absent (omitempty) means no updates.
func respList(resp map[string]any, key string) []any {
	out, _ := resp[key].([]any)
	return out
}

package transport

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"fast_chat/model"
	"fast_chat/ratelimit"
	"fast_chat/sse"
)

// subscribeUserEvents opens a bound SSE connection for the user so a test can
// read the events the transport fans out.
func subscribeUserEvents(t *testing.T, hub *sse.Hub, userID string) *sse.Connection {
	t.Helper()

	conn := hub.Register("test-conn-" + userID)
	if _, err := hub.BindSession(conn.ID, userID, "test-session-"+userID, time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { hub.Unregister(conn.ID, conn) })

	return conn
}

// expectEvent waits for the next event with the wanted name, skipping the
// presence and chat events the same request may produce.
func expectEvent(t *testing.T, conn *sse.Connection, name string) any {
	t.Helper()

	deadline := time.After(2 * time.Second)
	for {
		select {
		case event := <-conn.Channel:
			if event.Event == name {
				return event.Data
			}
		case <-deadline:
			t.Fatalf("no %q event was delivered", name)
		}
	}
}

func TestUpdateMeChangesOnlyTheDisplayName(t *testing.T) {
	ts := newDomainTestServer(t)
	alice := createTestUser(t, ts.Store)
	conn := subscribeUserEvents(t, ts.Hub, alice.ID)

	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPatch, "/api/users/me", alice.Token,
		`{"displayName":"  Alice Cooper  "}`))

	if rec.Code != http.StatusOK {
		t.Fatalf("PATCH /api/users/me = %d: %s", rec.Code, rec.Body.String())
	}

	resp := decodeBody(t, rec)
	user, ok := resp["user"].(map[string]any)
	if !ok {
		t.Fatalf("response has no user: %v", resp)
	}
	if user["id"] != alice.ID || user["username"] != "alice" {
		t.Fatalf("identity changed: %v", user)
	}
	if user["displayName"] != "Alice Cooper" || user["nick"] != "Alice Cooper" {
		t.Fatalf("display name = %v", user)
	}

	payload, ok := expectEvent(t, conn, "user_updated").(model.PublicUser)
	if !ok {
		t.Fatal("user_updated payload is not a PublicUser")
	}
	if payload.ID != alice.ID || payload.DisplayName != "Alice Cooper" ||
		payload.Username != "alice" || payload.Nick != "Alice Cooper" {

		t.Fatalf("user_updated payload = %+v", payload)
	}

	stored, ok := ts.Store.GetUserByID(context.Background(), alice.ID)
	if !ok || stored.Username != "alice" || stored.DisplayName != "Alice Cooper" {
		t.Fatalf("stored user = %+v", stored)
	}

	// Re-sending the same name is a no-op: no write, no user_updated event.
	for len(conn.Channel) > 0 {
		<-conn.Channel
	}
	rec = httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPatch, pathProfile, alice.Token,
		`{"displayName":"Alice Cooper"}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("repeated PATCH = %d: %s", rec.Code, rec.Body.String())
	}
	deadline := time.After(300 * time.Millisecond)
	for {
		select {
		case event := <-conn.Channel:
			if event.Event == "user_updated" {
				t.Fatalf("a no-op rename emitted user_updated: %+v", event.Data)
			}
		case <-deadline:
			return
		}
	}
}

// The profile write has its own bucket: a rename costs every co-member a
// cached-chat rewrite, so it must not ride the generic limiter.
func TestProfileIsRateLimited(t *testing.T) {
	rl := &RateLimiters{
		Extractor: ratelimit.NewClientIPExtractor(nil),
		Profile:   ratelimit.New(1, time.Minute, 100),
	}
	t.Cleanup(func() { rl.Profile.Close() })
	transport, _, st := newTransportFixture(t, rl)
	alice := createTestUser(t, st)

	first := httptest.NewRecorder()
	transport.Handler().ServeHTTP(first, bearerReq(t, http.MethodPatch, pathProfile, alice.Token,
		`{"displayName":"Alice One"}`))
	if first.Code != http.StatusOK {
		t.Fatalf("first PATCH = %d: %s", first.Code, first.Body.String())
	}

	second := httptest.NewRecorder()
	transport.Handler().ServeHTTP(second, bearerReq(t, http.MethodPatch, pathProfile, alice.Token,
		`{"displayName":"Alice Two"}`))
	if second.Code != http.StatusTooManyRequests {
		t.Fatalf("second PATCH = %d, want 429: %s", second.Code, second.Body.String())
	}
	if second.Header().Get("Retry-After") == "" {
		t.Error("429 response must carry Retry-After")
	}
}

func TestUpdateMeValidation(t *testing.T) {
	ts := newDomainTestServer(t)
	alice := createTestUser(t, ts.Store)

	cases := []string{
		`{"displayName":""}`,
		`{"displayName":"   "}`,
		`{"displayName":"` + strings.Repeat("x", 65) + `"}`,
		`{"displayName":"` + strings.Repeat("я", 65) + `"}`,
	}
	for _, body := range cases {
		rec := httptest.NewRecorder()
		ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPatch, "/api/users/me", alice.Token, body))
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("body %q = %d, want 400: %s", body, rec.Code, rec.Body.String())
		}
	}

	// A name of exactly 64 runes is accepted (the limit is runes, not bytes).
	body := `{"displayName":"` + strings.Repeat("я", 64) + `"}`
	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPatch, "/api/users/me", alice.Token, body))
	if rec.Code != http.StatusOK {
		t.Fatalf("64-rune name = %d: %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPatch, "/api/users/me", "", `{"displayName":"x"}`))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous request = %d, want 401", rec.Code)
	}

	// The body is closed to unknown fields, so a username or id cannot even
	// be smuggled into the profile update.
	rec = httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPatch, "/api/users/me", alice.Token,
		`{"displayName":"Alice","username":"mallory"}`))
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("extra fields = %d, want 422: %s", rec.Code, rec.Body.String())
	}
}

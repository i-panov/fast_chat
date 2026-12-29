package transport

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestAdminSettingsRequireAdmin(t *testing.T) {
	tr, st := newAdminTransport(t)
	alice := createTestUser(t, st)

	rec := adminRequest(t, tr, http.MethodGet, "/api/admin/settings", alice.Token, "")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("non-admin get settings = %d, want 403: %s", rec.Code, rec.Body.String())
	}
	rec = adminRequest(t, tr, http.MethodPut, "/api/admin/settings", alice.Token,
		`{"settings":{"messageEditTTL":0,"messageDeleteTTL":0}}`)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("non-admin put settings = %d, want 403: %s", rec.Code, rec.Body.String())
	}
}

func TestAdminSettingsApplyToConfigAndValidation(t *testing.T) {
	tr, st := newAdminTransport(t)
	ctx := context.Background()
	alice := createTestUser(t, st)
	if err := st.AdminSetUserAdmin(ctx, alice.ID, true, nil); err != nil {
		t.Fatal(err)
	}

	rec := adminRequest(t, tr, http.MethodGet, "/api/admin/settings", alice.Token, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("get settings = %d: %s", rec.Code, rec.Body.String())
	}
	var initial struct {
		Settings struct {
			MessageEditTTL   int `json:"messageEditTTL"`   //nolint:tagliatelle // wire format fixed by the frontend
			MessageDeleteTTL int `json:"messageDeleteTTL"` //nolint:tagliatelle // wire format fixed by the frontend
		} `json:"settings"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &initial); err != nil {
		t.Fatal(err)
	}
	if initial.Settings.MessageEditTTL != 300 || initial.Settings.MessageDeleteTTL != 0 {
		t.Fatalf("initial settings = %+v, want 300/0", initial.Settings)
	}

	// Invalid values are rejected with 400 and leave the old settings intact.
	for _, body := range []string{
		`{"settings":{"messageEditTTL":-2,"messageDeleteTTL":0}}`,
		`{"settings":{"messageEditTTL":0,"messageDeleteTTL":315360001}}`,
	} {
		rec = adminRequest(t, tr, http.MethodPut, "/api/admin/settings", alice.Token, body)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("invalid put %s = %d, want 400: %s", body, rec.Code, rec.Body.String())
		}
	}

	rec = adminRequest(t, tr, http.MethodPut, "/api/admin/settings", alice.Token,
		`{"settings":{"messageEditTTL":0,"messageDeleteTTL":-1}}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("put settings = %d: %s", rec.Code, rec.Body.String())
	}

	rec = adminRequest(t, tr, http.MethodGet, "/api/config", "", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("config = %d: %s", rec.Code, rec.Body.String())
	}
	var cfg struct {
		MessageEditTTL   int `json:"messageEditTTL"`   //nolint:tagliatelle // wire format fixed by the frontend
		MessageDeleteTTL int `json:"messageDeleteTTL"` //nolint:tagliatelle // wire format fixed by the frontend
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &cfg); err != nil {
		t.Fatal(err)
	}
	if cfg.MessageEditTTL != 0 || cfg.MessageDeleteTTL != -1 {
		t.Fatalf("public config = %+v, want 0/-1", cfg)
	}

	rec = adminRequest(t, tr, http.MethodGet, "/api/admin/audit", alice.Token, "")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"action":"settings.update"`) {
		t.Fatalf("audit = %d: %s", rec.Code, rec.Body.String())
	}
}

func TestAdminSettingsForbidDeleteAtTransport(t *testing.T) {
	ts := newDomainTestServer(t)
	ctx := context.Background()
	alice := createTestUser(t, ts.Store)
	bob, err := ts.Store.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := ts.Store.AdminSetUserAdmin(ctx, alice.ID, true, nil); err != nil {
		t.Fatal(err)
	}
	chat, err := ts.Store.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	msg, _, err := ts.Store.AddMessage(ctx, chat.ID, "", alice.ID, "alice", "hello", "", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}

	rec := adminRequest(t, ts.Transport, http.MethodPut, "/api/admin/settings", alice.Token,
		`{"settings":{"messageEditTTL":-1,"messageDeleteTTL":0}}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("put settings = %d: %s", rec.Code, rec.Body.String())
	}

	rec = adminRequest(t, ts.Transport, http.MethodPatch,
		"/api/chats/"+chat.ID+"/messages/"+msg.ID, alice.Token, `{"text":"changed"}`)
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "editing not allowed") {
		t.Fatalf("edit forbidden = %d: %s", rec.Code, rec.Body.String())
	}
}

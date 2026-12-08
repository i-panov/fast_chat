package transport

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"fast_chat/federation"
	"fast_chat/model"
)

// TestFederatedServeFileRejectsTraversal is the regression test for the
// missing traversal guard on the federated file serve path: a corrupted
// StoragePath escaping the uploads directory must be refused with 404 (the
// same code the user-facing serve path uses), never served.
func TestFederatedServeFileRejectsTraversal(t *testing.T) {
	ts := newDomainTestServer(t)
	h, st, fm := ts.Handler, ts.Store, ts.Fed
	ctx := context.Background()

	// A sentinel file outside the uploads dir: without the guard the handler
	// resolves Join(uploadsDir, "../sentinel.txt") to it and serves 200.
	sentinel := "federated-traversal-sentinel"
	if err := os.WriteFile(filepath.Join(filepath.Dir(ts.Cfg.Uploads.Dir), "sentinel.txt"), []byte(sentinel), 0o600); err != nil {
		t.Fatal(err)
	}

	alice := createTestUser(t, st)
	peerDomain := fm.ServerDomain()

	evil, err := st.SaveFile(ctx, "evil-hash", "text/plain; charset=utf-8", int64(len(sentinel)), "evil.txt", "../sentinel.txt", alice.ID)
	if err != nil {
		t.Fatal(err)
	}

	chat := &model.Chat{
		ID:           "fed-chat-traversal",
		Members:      []string{alice.ID, "peer:" + peerDomain},
		RemoteServer: peerDomain,
		CreatedAt:    time.Now().UTC(),
	}
	if err := st.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}

	msg, _, err := st.AddMessage(ctx, chat.ID, "", alice.ID, alice.Username, "f", "msg-evil", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AddMessageFiles(ctx, msg.ID, []string{evil.ID}); err != nil {
		t.Fatal(err)
	}

	uri := "/api/federated/files/" + evil.ID
	timestamp := time.Now().Unix()
	sig, err := fm.Sign(peerDomain, http.MethodGet, uri, nil, timestamp, "nonce-traversal")
	if err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequestWithContext(ctx, http.MethodGet, uri, nil)
	req.Header.Set("X-Federation-Server", peerDomain)
	req.Header.Set(federation.ProtocolHeader, strconv.Itoa(federation.CurrentProtocolVersion))
	req.Header.Set("X-Federation-Signature", sig)
	req.Header.Set("X-Federation-Timestamp", strconv.FormatInt(timestamp, 10))
	req.Header.Set(federation.NonceHeader, "nonce-traversal")

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("traversal serve = %d, want 404", rec.Code)
	}
	if strings.Contains(rec.Body.String(), sentinel) {
		t.Fatal("traversal served bytes from outside the uploads dir")
	}
}

// TestServeFileRejectsTraversal pins the existing user-facing guard: a
// corrupted StoragePath is refused with 404 even for a member who could
// otherwise read the file.
func TestServeFileRejectsTraversal(t *testing.T) {
	ts := newDomainTestServer(t)
	h, st := ts.Handler, ts.Store
	ctx := context.Background()

	alice := createTestUser(t, st)

	sentinel := "local-traversal-sentinel"
	if err := os.WriteFile(filepath.Join(filepath.Dir(ts.Cfg.Uploads.Dir), "local-sentinel.txt"), []byte(sentinel), 0o600); err != nil {
		t.Fatal(err)
	}

	evil, err := st.SaveFile(ctx, "evil-hash-local", "text/plain; charset=utf-8", int64(len(sentinel)), "evil.txt", "../local-sentinel.txt", alice.ID)
	if err != nil {
		t.Fatal(err)
	}

	chat, err := st.EnsureSelfChat(ctx, alice.ID)
	if err != nil {
		t.Fatal(err)
	}
	msg, _, err := st.AddMessage(ctx, chat.ID, "", alice.ID, alice.Username, "f", "msg-evil-local", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AddMessageFiles(ctx, msg.ID, []string{evil.ID}); err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/files/"+evil.ID, alice.Token, ""))

	if rec.Code != http.StatusNotFound {
		t.Fatalf("traversal serve = %d, want 404", rec.Code)
	}
	if strings.Contains(rec.Body.String(), sentinel) {
		t.Fatal("traversal served bytes from outside the uploads dir")
	}
}

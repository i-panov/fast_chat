package transport

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"fast_chat/config"
	"fast_chat/federation"
	"fast_chat/internal/filestage"
	"fast_chat/service"
	"fast_chat/sse"
	"fast_chat/store"
)

// domainTestServer bundles the collaborators a domain test needs.
type domainTestServer struct {
	Handler   http.Handler
	Store     *store.Store
	Hub       *sse.Hub
	Cfg       *config.Config
	Fed       *federation.Manager
	Transport *Transport
	Svc       *service.Service
}

// newDomainTestServer builds a full transport (all domains) wired with real
// collaborators.
func newDomainTestServer(t *testing.T) *domainTestServer {
	t.Helper()

	st := newTestStore(t)
	hub := newTestHub()
	cfg := testAPIConfig()
	cfg.Uploads = config.UploadsConfig{Dir: t.TempDir()}

	key, err := federation.LoadOrGenerateKeys(filepath.Join(t.TempDir(), "fed.key"))
	if err != nil {
		t.Fatal(err)
	}

	fm := federation.New(key, cfg.Server.Domain, "http", 5, false)
	svc := service.New(st, cfg, hub, nil)
	fed := federation.NewClient(fm, cfg.Server.Domain, "http", 5, false)
	transport := New(&Deps{
		Hub:           hub,
		Store:         st,
		Svc:           svc,
		Cfg:           cfg,
		FedManager:    fm,
		FedClient:     fed,
		PushPublicKey: func() (string, bool) { return "", false },
		Version:       "test-version",
		Commit:        "test-commit",
	})

	return &domainTestServer{Handler: transport.Handler(), Store: st, Hub: hub, Cfg: cfg, Fed: fm, Transport: transport, Svc: svc}
}

// bearerReq builds an authenticated JSON request.
func bearerReq(t *testing.T, method, path, token, body string) *http.Request {
	t.Helper()

	var reader *strings.Reader
	if body == "" {
		reader = strings.NewReader("")
	} else {
		reader = strings.NewReader(body)
	}

	req := httptest.NewRequestWithContext(context.Background(), method, path, reader)
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}

	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}

	return req
}

func decodeBody(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()

	var resp map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("body not JSON: %v (body=%q)", err, rec.Body.String())
	}

	return resp
}

func TestConfigEndpoint(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/config", "", ""))

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	resp := decodeBody(t, rec)
	if resp["version"] != "test-version" {
		t.Errorf("version = %v", resp["version"])
	}

	if _, has := resp["messageEditTTL"]; !has {
		t.Errorf("missing messageEditTTL in %v", resp)
	}
}

func TestSearchUsersShortQuery(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	st := ts.Store
	user := createTestUser(t, st)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/users/search?q=a", user.Token, ""))

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	resp := decodeBody(t, rec)
	users, isSlice := resp["users"].([]any)
	if !isSlice || len(users) != 0 {
		t.Errorf("expected empty users list, got %v", resp["users"])
	}
}

func TestPublicKeyFlow(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	st := ts.Store
	user := createTestUser(t, st)

	// Invalid key is rejected with the pre-migration message.
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPut, "/api/users/public-key", user.Token, `{"publicKey":"not-base64!!","identityPublicKey":"`+base64.StdEncoding.EncodeToString(make([]byte, 32))+`","masterKeyVersion":1}`))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", rec.Code, rec.Body.String())
	}

	if resp := decodeBody(t, rec); resp["error"] != "invalid public key" {
		t.Errorf("error = %v", resp["error"])
	}

	// A valid 32-byte base64 key is accepted.
	valid := base64.StdEncoding.EncodeToString(make([]byte, 32))
	identity := base64.StdEncoding.EncodeToString(make([]byte, 32))
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPut, "/api/users/public-key", user.Token, `{"publicKey":"`+valid+`","identityPublicKey":"`+identity+`","masterKeyVersion":1}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	// Fetching it back works.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/users/"+user.ID+"/public-key", user.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	resp := decodeBody(t, rec)
	if resp["publicKey"] == "" || resp["identityPublicKey"] == "" {
		t.Errorf("expected master public keys, got %v", resp)
	}
	if resp["masterKeyVersion"] != float64(1) {
		t.Errorf("masterKeyVersion = %v", resp["masterKeyVersion"])
	}
}

func TestKeyBackupFlow(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	st := ts.Store
	user := createTestUser(t, st)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPut, "/api/users/key-backup", user.Token, `{"backup":"not base64!","masterKeyVersion":1}`))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", rec.Code, rec.Body.String())
	}

	legacy := base64.StdEncoding.EncodeToString([]byte(`{"v":2,"salt":"x"}`))
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPut, "/api/users/key-backup", user.Token, `{"backup":"`+legacy+`","masterKeyVersion":1}`))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for legacy blob, got %d: %s", rec.Code, rec.Body.String())
	}

	validBackup := base64.StdEncoding.EncodeToString([]byte(`{"v":4,"password":"cGFzcw=="}`))
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPut, "/api/users/key-backup", user.Token, `{"backup":"`+validBackup+`","masterKeyVersion":1}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/users/key-backup", user.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	if resp := decodeBody(t, rec); resp["backup"] != validBackup {
		t.Errorf("backup = %v", resp["backup"])
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodDelete, "/api/users/key-backup?masterKeyVersion=1", user.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/users/key-backup", user.Token, ""))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 after delete, got %d", rec.Code)
	}
}

func TestPushEndpoints(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	st := ts.Store
	user := createTestUser(t, st)

	// No push sender configured in tests: nil PushPublicKey → 404.
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/push/vapid-public-key", "", ""))
	if rec.Code != http.StatusOK && rec.Code != http.StatusNotFound {
		t.Fatalf("unexpected vapid status %d", rec.Code)
	}

	// Missing fields → pre-migration message.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/push/subscribe", user.Token, `{"endpoint":"https://fcm.googleapis.com/fcm/send/x","p256dh":"","auth":""}`))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", rec.Code, rec.Body.String())
	}

	if resp := decodeBody(t, rec); resp["error"] != "endpoint, p256dh, and auth are required" {
		t.Errorf("error = %v", resp["error"])
	}

	// Unknown push service domain → invalid endpoint.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/push/subscribe", user.Token,
		`{"endpoint":"https://evil.example.com/sub","p256dh":"k","auth":"a"}`))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", rec.Code, rec.Body.String())
	}

	if resp := decodeBody(t, rec); resp["error"] != "invalid push endpoint" {
		t.Errorf("error = %v", resp["error"])
	}

	// Deleting requires the endpoint.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodDelete, "/api/push/subscribe", user.Token, `{}`))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", rec.Code)
	}
}

func TestCreatePrivateChatAndMessages(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	st := ts.Store
	alice := createTestUser(t, st)

	// Create a second user to chat with.
	bob, err := st.CreateUser(context.Background(), "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	// Create private chat → 201 {"chat":...}.
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/chats", alice.Token, `{"type":"private","withUserId":"`+bob.ID+`"}`))
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", rec.Code, rec.Body.String())
	}

	chatID, _ := decodeBody(t, rec)["chat"].(map[string]any)["id"].(string)
	if chatID == "" {
		t.Fatal("expected chat id in response")
	}

	// Empty message is rejected by the service with the pre-migration message.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/chats/"+chatID+"/messages", alice.Token, `{"id":"m1","text":""}`))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", rec.Code, rec.Body.String())
	}

	// Send a message → 201 {"message":...}.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/chats/"+chatID+"/messages", alice.Token, `{"id":"m2","text":"hello"}`))
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", rec.Code, rec.Body.String())
	}

	if resp := decodeBody(t, rec); resp["message"] == nil {
		t.Errorf("expected message in response, got %v", resp)
	}

	// List messages → {messages, nextCursor}.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/chats/"+chatID+"/messages", alice.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}

	resp := decodeBody(t, rec)
	messages, isSlice := resp["messages"].([]any)
	if !isSlice || len(messages) != 1 {
		t.Errorf("expected 1 message, got %v", resp["messages"])
	}

	if _, has := resp["nextCursor"]; !has {
		t.Errorf("missing nextCursor in %v", resp)
	}

	// Typing → ok.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/chats/"+chatID+"/typing", alice.Token, `{"active":true}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}

	// A user outside the chat is forbidden.
	carol, err := st.CreateUser(context.Background(), "carol@test.local", "carol", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/chats/"+chatID+"/messages", carol.Token, ""))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-member, got %d: %s", rec.Code, rec.Body.String())
	}
}

func TestMarkMessagesReadValidation(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	st := ts.Store
	user := createTestUser(t, st)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/messages/read", user.Token, `{"messageIDs":[],"chatId":"c1"}`))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", rec.Code, rec.Body.String())
	}

	if resp := decodeBody(t, rec); resp["error"] != "messageIds and chatId are required" {
		t.Errorf("error = %v", resp["error"])
	}

	rec = httptest.NewRecorder()
	tooMany := `{"messageIDs":[` + strings.Repeat(`"x",`, 101) + `"x"],"chatId":"c1"}`
	h.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/messages/read", user.Token, tooMany))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", rec.Code)
	}

	if resp := decodeBody(t, rec); resp["error"] != "too many message IDs" {
		t.Errorf("error = %v", resp["error"])
	}
}

func TestSyncValidation(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	st := ts.Store
	user := createTestUser(t, st)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/sync?since=garbage", user.Token, ""))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", rec.Code, rec.Body.String())
	}

	if resp := decodeBody(t, rec); resp["error"] != "invalid since timestamp" {
		t.Errorf("error = %v", resp["error"])
	}
}

func TestFileExistsValidation(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	st := ts.Store
	user := createTestUser(t, st)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/files/exists", user.Token, ""))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", rec.Code)
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/files/exists?hash=zzz", user.Token, ""))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", rec.Code)
	}

	validHash := strings.Repeat("ab", 32)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/files/exists?hash="+validHash, user.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}

	if resp := decodeBody(t, rec); resp["exists"] != false {
		t.Errorf("exists = %v", resp["exists"])
	}
}

func TestFileUploadAndServe(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	st := ts.Store
	user := createTestUser(t, st)

	// Build a multipart upload body.
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)

	part, err := writer.CreateFormFile("file", "hello.txt")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := part.Write([]byte("hello world")); err != nil {
		t.Fatal(err)
	}

	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/files/upload", &buf)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+user.Token)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", rec.Code, rec.Body.String())
	}

	fileMap, _ := decodeBody(t, rec)["file"].(map[string]any)
	fileID, _ := fileMap["id"].(string)
	if fileID == "" {
		t.Fatal("expected file id in response")
	}

	// Attach the file to a chat message (access requires chat membership).
	_, err = st.CreateUser(context.Background(), "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/chats", user.Token, `{"type":"private","withUserId":"bob:localhost:8080"}`))
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201 for chat, got %d: %s", rec.Code, rec.Body.String())
	}

	chatID, _ := decodeBody(t, rec)["chat"].(map[string]any)["id"].(string)

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/chats/"+chatID+"/messages", user.Token,
		`{"id":"fm1","text":"with file","fileIDs":["`+fileID+`"]}`))
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201 for message, got %d: %s", rec.Code, rec.Body.String())
	}

	// Download the file back.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/files/"+fileID, user.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}

	if got := rec.Body.String(); got != "hello world" {
		t.Errorf("file content = %q", got)
	}

	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/plain") {
		t.Errorf("Content-Type = %q, want text/plain", ct)
	}

	if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Error("missing nosniff header")
	}
}

func TestFederatedEndpointRequiresSignature(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/federated/users/search?q=alice", "", ""))

	// No federation headers: the transport middleware rejects with 401 and the
	// pre-migration error shape.
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d: %s", rec.Code, rec.Body.String())
	}

	if resp := decodeBody(t, rec); resp["error"] != "unauthorized" {
		t.Errorf("error = %v", resp["error"])
	}
}

func TestMasterKeyVersionIsMonotonic(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	user := createTestUser(t, ts.Store)

	keyA := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{1}, 32))
	keyB := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{2}, 32))
	identity := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{3}, 32))
	putKey := func(publicKey string, version int) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		body := `{"publicKey":"` + publicKey + `","identityPublicKey":"` + identity + `","masterKeyVersion":` + strconv.Itoa(version) + `}`
		h.ServeHTTP(rec, bearerReq(t, http.MethodPut, "/api/users/public-key", user.Token, body))
		return rec
	}

	if rec := putKey(keyA, 1); rec.Code != http.StatusOK {
		t.Fatalf("first key = %d: %s", rec.Code, rec.Body.String())
	}
	// A second key under the same version is a rollback, not an update.
	if rec := putKey(keyB, 1); rec.Code != http.StatusConflict {
		t.Fatalf("same-version different key = %d: %s", rec.Code, rec.Body.String())
	}
	if rec := putKey(keyB, 2); rec.Code != http.StatusOK {
		t.Fatalf("higher version = %d: %s", rec.Code, rec.Body.String())
	}

	backup := base64.StdEncoding.EncodeToString([]byte(`{"v":4,"password":"cGFzcw=="}`))
	putBackup := func(version int) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		body := `{"backup":"` + backup + `","masterKeyVersion":` + strconv.Itoa(version) + `}`
		h.ServeHTTP(rec, bearerReq(t, http.MethodPut, "/api/users/key-backup", user.Token, body))
		return rec
	}
	if rec := putBackup(1); rec.Code != http.StatusConflict {
		t.Fatalf("stale backup = %d: %s", rec.Code, rec.Body.String())
	}
	if rec := putBackup(2); rec.Code != http.StatusOK {
		t.Fatalf("current backup = %d: %s", rec.Code, rec.Body.String())
	}
}

func TestFederatedSignedRequestFlow(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	st := ts.Store
	fm := ts.Fed

	alice := createTestUser(t, st)

	// A correctly signed request must reach the operation.
	timestamp := time.Now().Unix()
	uri := "/api/federated/users/search?q=alice"
	ownDomain := fm.ServerDomain()

	signature, err := fm.Sign(ownDomain, http.MethodGet, uri, nil, timestamp, "test-nonce")
	if err != nil {
		t.Fatal(err)
	}

	req := bearerReq(t, http.MethodGet, uri, "", "")
	req.Header.Set("X-Federation-Server", ownDomain)
	req.Header.Set(federation.ProtocolHeader, strconv.Itoa(federation.CurrentProtocolVersion))
	req.Header.Set("X-Federation-Signature", signature)
	req.Header.Set("X-Federation-Timestamp", strconv.FormatInt(timestamp, 10))
	req.Header.Set(federation.NonceHeader, "test-nonce")

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for signed request, got %d: %s", rec.Code, rec.Body.String())
	}

	resp := decodeBody(t, rec)
	users, isSlice := resp["users"].([]any)
	if !isSlice {
		t.Fatalf("expected users list, got %v", resp)
	}

	// alice belongs to this server; she must be visible to remote search.
	found := false

	for _, u := range users {
		if m, _ := u.(map[string]any); m["nick"] == "alice" && m["id"] == alice.ID {
			found = true
		}
	}

	if !found {
		t.Errorf("alice not found in remote search results: %v", users)
	}

	// A request without the protocol header is v1 and must be refused before
	// its v3 payload is silently dropped.
	legacyTS := time.Now().Unix()
	legacySig, err := fm.Sign(ownDomain, http.MethodGet, uri, nil, legacyTS, "no-proto")
	if err != nil {
		t.Fatal(err)
	}
	legacyReq := bearerReq(t, http.MethodGet, uri, "", "")
	legacyReq.Header.Set("X-Federation-Server", ownDomain)
	legacyReq.Header.Set("X-Federation-Signature", legacySig)
	legacyReq.Header.Set("X-Federation-Timestamp", strconv.FormatInt(legacyTS, 10))
	legacyReq.Header.Set(federation.NonceHeader, "no-proto")
	legacyRec := httptest.NewRecorder()
	h.ServeHTTP(legacyRec, legacyReq)
	if legacyRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for v1 request, got %d: %s", legacyRec.Code, legacyRec.Body.String())
	}

	// A bad signature is rejected with the pre-migration 401 shape.
	req = bearerReq(t, http.MethodGet, uri, "", "")
	req.Header.Set("X-Federation-Server", "remote.example.com")
	req.Header.Set("X-Federation-Signature", "badsig")
	req.Header.Set("X-Federation-Timestamp", strconv.FormatInt(timestamp, 10))
	req.Header.Set(federation.NonceHeader, "test-nonce")

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for bad signature, got %d: %s", rec.Code, rec.Body.String())
	}
}

func TestOversizedUploadRejected(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler

	alice := createTestUser(t, ts.Store)

	// Shrink the upload cap for the test; the upload handler reads it at
	// request time.
	prev := filestage.MaxUploadSize
	filestage.MaxUploadSize = 64 << 10
	t.Cleanup(func() { filestage.MaxUploadSize = prev })

	big := bytes.Repeat([]byte("x"), 128<<10)

	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)

	part, err := writer.CreateFormFile("file", "big.bin")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := part.Write(big); err != nil {
		t.Fatal(err)
	}

	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/files/upload", &buf)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+alice.Token)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	// Legacy parity: 413 "file too large" (MaxBytesReader trips, ParseMultipartForm fails).
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413, got %d: %s", rec.Code, rec.Body.String())
	}

	if resp := decodeBody(t, rec); resp["error"] != "file too large" {
		t.Errorf("error = %v", resp["error"])
	}
}

func TestOversizedFederatedBodyRejected(t *testing.T) {
	ts := newDomainTestServer(t)
	h, fm := ts.Handler, ts.Fed

	// A signed federated request whose body exceeds the 1 MiB signature cap
	// must be rejected with 413 (pre-migration parity), not panic or hang.
	timestamp := time.Now().Unix()
	uri := "/api/federated/chats"
	big := bytes.Repeat([]byte("a"), (1<<20)+1024)

	signature, err := fm.Sign(fm.ServerDomain(), http.MethodPost, uri, big, timestamp, "test-nonce")
	if err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, uri, bytes.NewReader(big))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Federation-Server", fm.ServerDomain())
	req.Header.Set(federation.ProtocolHeader, strconv.Itoa(federation.CurrentProtocolVersion))
	req.Header.Set("X-Federation-Signature", signature)
	req.Header.Set("X-Federation-Timestamp", strconv.FormatInt(timestamp, 10))
	req.Header.Set(federation.NonceHeader, "test-nonce")

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413, got %d: %s", rec.Code, rec.Body.String())
	}

	if resp := decodeBody(t, rec); resp["error"] != "request body too large" {
		t.Errorf("error = %v", resp["error"])
	}
}

const (
	tinyPNG = "\x89PNG\r\n\x1a\nfake-png-bytes"
	htmlDoc = "<!doctype html><html><body><script>alert(1)</script></body></html>"
)

// uploadViaAPI uploads body as filename and returns the file ID.
func uploadViaAPI(t *testing.T, h http.Handler, token, filename, body string) string {
	t.Helper()

	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)

	part, err := writer.CreateFormFile("file", filename)
	if err != nil {
		t.Fatal(err)
	}

	if _, err := part.Write([]byte(body)); err != nil {
		t.Fatal(err)
	}

	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/files/upload", &buf)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+token)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusCreated {
		t.Fatalf("upload %s: expected 201, got %d: %s", filename, rec.Code, rec.Body.String())
	}

	id, _ := decodeBody(t, rec)["file"].(map[string]any)["id"].(string)
	if id == "" {
		t.Fatalf("upload %s: missing file id", filename)
	}

	return id
}

func TestFileServingSecurityPolicy(t *testing.T) {
	ts := newDomainTestServer(t)
	h, st := ts.Handler, ts.Store

	alice := createTestUser(t, st)

	bob, err := st.CreateUser(context.Background(), "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/chats", alice.Token, `{"type":"private","withUserId":"`+bob.ID+`"}`))
	if rec.Code != http.StatusCreated {
		t.Fatalf("chat create: expected 201, got %d: %s", rec.Code, rec.Body.String())
	}

	chatID, _ := decodeBody(t, rec)["chat"].(map[string]any)["id"].(string)

	attach := func(fileID, messageID string) {
		msg, _, err := st.AddMessage(context.Background(), chatID, "", alice.ID, alice.Username, "f", messageID, "", nil, false, "")
		if err != nil {
			t.Fatal(err)
		}

		if err := st.AddMessageFiles(context.Background(), msg.ID, []string{fileID}); err != nil {
			t.Fatal(err)
		}
	}

	// MIME sniffing ignores the client-provided filename/content type: PNG
	// bytes under an .html name are detected as image/png.
	pngID := uploadViaAPI(t, h, alice.Token, "evil.html", tinyPNG)

	fileRecord, err := st.GetFile(context.Background(), pngID)
	if err != nil {
		t.Fatal(err)
	}

	if fileRecord.MimeType != "image/png" {
		t.Errorf("png sniffed mime = %q, want image/png", fileRecord.MimeType)
	}

	// HTML bytes under a .png name are detected as text/html...
	htmlID := uploadViaAPI(t, h, alice.Token, "doc.png", htmlDoc)

	fileRecord, err = st.GetFile(context.Background(), htmlID)
	if err != nil {
		t.Fatal(err)
	}

	if !strings.HasPrefix(fileRecord.MimeType, "text/html") {
		t.Errorf("html sniffed mime = %q, want text/html", fileRecord.MimeType)
	}

	// ...and forced to attachment when served (XSS neutralised).
	attach(htmlID, "msg-html")

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/files/"+htmlID, alice.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("download: expected 200, got %d", rec.Code)
	}

	if disp := rec.Header().Get("Content-Disposition"); !strings.HasPrefix(disp, "attachment") {
		t.Errorf("html disposition = %q, want attachment", disp)
	}

	// Safe image types are served inline.
	attach(pngID, "msg-png")

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/files/"+pngID, alice.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("download: expected 200, got %d", rec.Code)
	}

	if disp := rec.Header().Get("Content-Disposition"); !strings.HasPrefix(disp, "inline") {
		t.Errorf("png disposition = %q, want inline", disp)
	}

	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "image/png") {
		t.Errorf("png content type = %q", ct)
	}
}

func TestServeFileRejectsNonMember(t *testing.T) {
	ts := newDomainTestServer(t)
	h, st := ts.Handler, ts.Store

	alice := createTestUser(t, st)
	carol, err := st.CreateUser(context.Background(), "carol@test.local", "carol", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	// A file that exists but is not attached to any of carol's chats.
	htmlID := uploadViaAPI(t, h, alice.Token, "secret.png", htmlDoc)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/files/"+htmlID, carol.Token, ""))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-member, got %d", rec.Code)
	}
}

func TestOpenAPIEndpointsServed(t *testing.T) {
	ts := newDomainTestServer(t)

	// The API is open source: the spec and docs are public by design.
	for _, path := range []string{"/openapi.json", "/openapi-3.0.json", "/docs"} {
		req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, path, http.NoBody)
		rec := httptest.NewRecorder()
		ts.Handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Errorf("GET %s = %d, want 200", path, rec.Code)
		}
	}

	// The /schemas/* route is disabled: it only served $schema references from
	// the (disabled) link transformer and answered null for unknown names.
	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/schemas/openapi.json", http.NoBody)
	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Errorf("GET /schemas/openapi.json = %d, want 404 (route disabled)", rec.Code)
	}
}

func TestUpdateUserAvatarAndFileAccess(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	st := ts.Store
	user := createTestUser(t, st)
	other, err := st.CreateUser(context.Background(), "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	file, err := st.SaveFile(context.Background(), "avatar-hash", "image/png", 12, "a.png", "a.png", user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(ts.Cfg.Uploads.Dir, file.StoragePath), []byte("avatar"), 0o600); err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/users/avatar", user.Token, `{"fileId":"`+file.ID+`"}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("set avatar = %d: %s", rec.Code, rec.Body.String())
	}
	resp := decodeBody(t, rec)
	pub, _ := resp["user"].(map[string]any)
	if pub["avatarUrl"] != "/api/files/"+file.ID {
		t.Fatalf("avatarUrl = %v", pub["avatarUrl"])
	}

	// A profile avatar is readable by another authenticated user, even
	// without a shared chat.
	fileRec := httptest.NewRecorder()
	h.ServeHTTP(fileRec, bearerReq(t, http.MethodGet, "/api/files/"+file.ID, other.Token, ""))
	if fileRec.Code != http.StatusOK {
		t.Fatalf("read avatar = %d: %s", fileRec.Code, fileRec.Body.String())
	}

	// A file uploaded by somebody else cannot be used as this user's avatar.
	foreign, err := st.SaveFile(context.Background(), "foreign-hash", "image/png", 12, "b.png", "b.png", other.ID)
	if err != nil {
		t.Fatal(err)
	}
	bad := httptest.NewRecorder()
	h.ServeHTTP(bad, bearerReq(t, http.MethodPost, "/api/users/avatar", user.Token, `{"fileId":"`+foreign.ID+`"}`))
	if bad.Code != http.StatusBadRequest {
		t.Fatalf("foreign avatar = %d: %s", bad.Code, bad.Body.String())
	}
}

func TestMessageReactionEndpoints(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	st := ts.Store
	user := createTestUser(t, st)
	chat, err := st.EnsureSelfChat(context.Background(), user.ID)
	if err != nil {
		t.Fatal(err)
	}
	msg, _, err := st.AddMessage(context.Background(), chat.ID, "", user.ID, user.Username, "hi", "m-reaction", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}

	path := "/api/chats/" + chat.ID + "/messages/" + msg.ID + "/reactions"
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPost, path, user.Token, `{"emoji":"👍"}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("add reaction = %d: %s", rec.Code, rec.Body.String())
	}
	resp := decodeBody(t, rec)
	reactions, _ := resp["reactions"].([]any)
	if len(reactions) != 1 {
		t.Fatalf("reactions = %v", resp["reactions"])
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodDelete, path+"/"+url.PathEscape("👍"), user.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("remove reaction = %d: %s", rec.Code, rec.Body.String())
	}
	resp = decodeBody(t, rec)
	if got, _ := resp["reactions"].([]any); len(got) != 0 {
		t.Fatalf("reactions after remove = %v", resp["reactions"])
	}
}

func TestChatPinEndpoints(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	st := ts.Store
	user := createTestUser(t, st)
	chat, err := st.EnsureSelfChat(context.Background(), user.ID)
	if err != nil {
		t.Fatal(err)
	}
	msg, _, err := st.AddMessage(context.Background(), chat.ID, "", user.ID, user.Username, "pin", "m-pin", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/chats/"+chat.ID+"/pins/"+msg.ID, user.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("pin = %d: %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/chats/"+chat.ID+"/pins", user.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("list pins = %d: %s", rec.Code, rec.Body.String())
	}
	resp := decodeBody(t, rec)
	messages, _ := resp["messages"].([]any)
	if len(messages) != 1 {
		t.Fatalf("pins = %v", resp["messages"])
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodDelete, "/api/chats/"+chat.ID+"/pins/"+msg.ID, user.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("unpin = %d: %s", rec.Code, rec.Body.String())
	}
}

func TestUserBlockEndpoints(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	st := ts.Store
	alice := createTestUser(t, st)
	bob, err := st.CreateUser(context.Background(), "bob-block@test.local", "bobblock", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/blocks/"+url.PathEscape(bob.ID), alice.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("block = %d: %s", rec.Code, rec.Body.String())
	}
	resp := decodeBody(t, rec)
	users, _ := resp["users"].([]any)
	if len(users) != 1 {
		t.Fatalf("blocks = %v", resp["users"])
	}

	// Blocked users disappear from search in both directions.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/users/search?q=bobblock", alice.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("search = %d: %s", rec.Code, rec.Body.String())
	}
	search := decodeBody(t, rec)
	if got, _ := search["users"].([]any); len(got) != 0 {
		t.Fatalf("blocked user still searchable: %v", search["users"])
	}

	// A private chat and a call are refused.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/chats", alice.Token, `{"type":"private","withUserId":"`+bob.ID+`"}`))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("chat with blocked = %d: %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodDelete, "/api/blocks/"+url.PathEscape(bob.ID), alice.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("unblock = %d: %s", rec.Code, rec.Body.String())
	}
}

func TestUserDeviceKeyEndpoints(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	st := ts.Store
	user := createTestUser(t, st)
	key := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32))

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodPut, "/api/users/device-key", user.Token, `{"publicKey":"`+key+`"}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("put device key = %d: %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/users/"+user.ID+"/device-keys", user.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("get device keys = %d: %s", rec.Code, rec.Body.String())
	}
	resp := decodeBody(t, rec)
	devices, _ := resp["devices"].([]any)
	if len(devices) != 1 {
		t.Fatalf("devices = %v", resp["devices"])
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, bearerReq(t, http.MethodDelete, "/api/users/device-key", user.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("delete device key = %d: %s", rec.Code, rec.Body.String())
	}
}

func TestBotAPIRoundTrip(t *testing.T) {
	ts := newDomainTestServer(t)
	owner := createTestUser(t, ts.Store)
	created, err := ts.Svc.CreateBot(context.Background(), owner.ID, "weather_bot", "Погода")
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/bot-api/getMe", created.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("getMe = %d: %s", rec.Code, rec.Body.String())
	}

	view, err := ts.Svc.OpenBotChat(context.Background(), owner.ID, "weather_bot")
	if err != nil {
		t.Fatal(err)
	}
	rec = httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/bot-api/sendMessage", created.Token,
		`{"chat_id":"`+view.ID+`","text":"hello"}`))
	if rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("sendMessage = %d: %s", rec.Code, rec.Body.String())
	}
}

func TestBotManagementAPI(t *testing.T) {
	ts := newDomainTestServer(t)
	owner := createTestUser(t, ts.Store)
	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/bots", owner.Token,
		`{"username":"managed_bot","displayName":"Managed"}`))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create bot = %d: %s", rec.Code, rec.Body.String())
	}
	var created struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil || created.Token == "" {
		t.Fatalf("created = %+v err=%v", created, err)
	}
	rec = httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodGet, "/api/bots", owner.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("list bots = %d: %s", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/bots/managed_bot/token", owner.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("rotate = %d: %s", rec.Code, rec.Body.String())
	}
}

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
)

func TestOversizedUploadRejected(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler

	alice := createTestUser(t, ts.Store)

	// Shrink the upload cap for the test; the upload handler reads it at
	// request time.
	prev := ts.Cfg.Uploads.MaxFileBytes
	ts.Cfg.Uploads.MaxFileBytes = 64 << 10
	t.Cleanup(func() { ts.Cfg.Uploads.MaxFileBytes = prev })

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

func TestUploadAtLimitAllowsMultipartOverhead(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	alice := createTestUser(t, ts.Store)

	prev := ts.Cfg.Uploads.MaxFileBytes
	ts.Cfg.Uploads.MaxFileBytes = 64 << 10
	t.Cleanup(func() { ts.Cfg.Uploads.MaxFileBytes = prev })

	// A plaintext file exactly at max_file_bytes must fit despite the
	// multipart boundary and headers around it.
	atLimit := bytes.Repeat([]byte("x"), 64<<10)
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	part, err := writer.CreateFormFile("file", "at-limit.bin")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(atLimit); err != nil {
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

	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201 at file limit, got %d: %s", rec.Code, rec.Body.String())
	}
}

func TestEncryptedUploadAllowsCiphertextOverhead(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	alice := createTestUser(t, ts.Store)

	prev := ts.Cfg.Uploads.MaxFileBytes
	ts.Cfg.Uploads.MaxFileBytes = 64 << 10
	t.Cleanup(func() { ts.Cfg.Uploads.MaxFileBytes = prev })

	// Encrypted uploads are slightly larger than their plaintext; the stage
	// limit must leave room for the FCFILE01 framing and AEAD tags.
	plaintextSize := int64(64 << 10)
	ciphertextSize := plaintextSize + fileEncryptionMagicBytes +
		(plaintextSize/fileEncryptionChunkSize+1)*fileEncryptionChunkOverhead
	ciphertext := bytes.Repeat([]byte("c"), int(ciphertextSize))
	hash := strings.Repeat("a", 64)
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	if err := writer.WriteField("encrypted", "true"); err != nil {
		t.Fatal(err)
	}
	if err := writer.WriteField("hash", hash); err != nil {
		t.Fatal(err)
	}
	part, err := writer.CreateFormFile("file", "encrypted")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(ciphertext); err != nil {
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

	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201 for oversized-ciphertext encrypted upload, got %d: %s", rec.Code, rec.Body.String())
	}
	if resp := decodeBody(t, rec); resp["file"] == nil {
		t.Fatalf("expected file metadata, got %v", resp)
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

func TestUploadCleansMultipartTempFiles(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	alice := createTestUser(t, ts.Store)

	tmpDir := t.TempDir()
	t.Setenv("TMPDIR", tmpDir)

	// A large non-file part used to spill to TMPDIR under
	// ParseMultipartForm; the streaming reader discards unknown fields and
	// never creates a multipart-* temp file.
	payload := bytes.Repeat([]byte("x"), (1<<20)+1024)
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	part, err := writer.CreateFormFile("wrong", "big.bin")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(payload); err != nil {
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
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 missing file, got %d: %s", rec.Code, rec.Body.String())
	}

	entries, err := os.ReadDir(tmpDir)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), "multipart-") {
			t.Fatalf("multipart temp file leaked: %s", entry.Name())
		}
	}
}

func TestStreamingUploadDoesNotSpoolToTempDir(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	alice := createTestUser(t, ts.Store)

	tmpDir := t.TempDir()
	t.Setenv("TMPDIR", tmpDir)

	payload := bytes.Repeat([]byte("x"), (2<<20)+123)
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	part, err := writer.CreateFormFile("file", "big.txt")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(payload); err != nil {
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
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", rec.Code, rec.Body.String())
	}
	entries, err := os.ReadDir(tmpDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("upload wrote temporary files to TMPDIR: %v", entries)
	}
}

func TestEncryptedUploadFieldsAfterFileStream(t *testing.T) {
	ts := newDomainTestServer(t)
	h := ts.Handler
	alice := createTestUser(t, ts.Store)

	clientHash := strings.Repeat("b", 64)
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	part, err := writer.CreateFormFile("file", "encrypted")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write([]byte("ciphertext-bytes")); err != nil {
		t.Fatal(err)
	}
	// Python/TypeScript streaming clients append encrypted/hash after file.
	if err := writer.WriteField("encrypted", "true"); err != nil {
		t.Fatal(err)
	}
	if err := writer.WriteField("hash", clientHash); err != nil {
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
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", rec.Code, rec.Body.String())
	}
	fileMap, _ := decodeBody(t, rec)["file"].(map[string]any)
	fileID, _ := fileMap["id"].(string)
	stored, err := ts.Store.GetFile(context.Background(), fileID)
	if err != nil {
		t.Fatal(err)
	}
	if !stored.Encrypted || stored.Hash != clientHash {
		t.Fatalf("stored file encrypted=%v hash=%q, want encrypted with %q", stored.Encrypted, stored.Hash, clientHash)
	}
}

func TestUploadLimitsAccountForChunkedCiphertextAtMaxConfig(t *testing.T) {
	ts := newDomainTestServer(t)
	cfg := ts.Cfg
	prev := cfg.Uploads.MaxFileBytes
	cfg.Uploads.MaxFileBytes = config.MaxUploadLimitBytes
	t.Cleanup(func() { cfg.Uploads.MaxFileBytes = prev })

	// At the 1 TiB configured cap the chunked FCFILE01 framing is ~5.24 MiB,
	// far above the old fixed 1 MiB margins. The staging/federated limit and
	// the multipart request cap must both cover a full-size ciphertext.
	plaintext := int64(config.MaxUploadLimitBytes)
	chunks := plaintext/fileEncryptionChunkSize + 1
	minimumCiphertext := plaintext + fileEncryptionMagicBytes + chunks*fileEncryptionChunkOverhead
	if got := maxStoredFileBytes(cfg); got < minimumCiphertext {
		t.Fatalf("maxStoredFileBytes = %d, want >= %d", got, minimumCiphertext)
	}
	if got := maxUploadBodyBytes(cfg); got < minimumCiphertext+uploadMultipartOverhead {
		t.Fatalf("maxUploadBodyBytes = %d, want >= %d", got, minimumCiphertext+uploadMultipartOverhead)
	}
	// Plaintext uploads keep the plaintext limit; encrypted ones include
	// framing. Verify the overhead is derived from the limit, not fixed.
	if encryptedFileOverhead(64<<10) >= encryptedFileOverhead(2<<30) {
		t.Fatalf("encryptedFileOverhead did not grow with the limit")
	}
}

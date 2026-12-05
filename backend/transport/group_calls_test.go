package transport

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/livekit/protocol/auth"

	"fast_chat/calls"
	"fast_chat/config"
	"fast_chat/model"
	"fast_chat/service"
	"fast_chat/store"
)

type fakeGroupCallAdmin struct {
	rooms map[string][]calls.LiveKitParticipant
}

func (f *fakeGroupCallAdmin) Participants(_ context.Context, room string) ([]calls.LiveKitParticipant, error) {
	return f.rooms[room], nil
}

func (f *fakeGroupCallAdmin) RemoveParticipant(context.Context, string, string) error { return nil }

func (f *fakeGroupCallAdmin) RoomExists(_ context.Context, room string) (bool, error) {
	_, ok := f.rooms[room]

	return ok, nil
}

func (f *fakeGroupCallAdmin) CloseRoom(context.Context, string) error { return nil }

func createGroupCallUser(t *testing.T, st *store.Store, nick string) *model.User {
	t.Helper()

	user, err := st.CreateUser(context.Background(), nick+"@test.local", nick, "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	return user
}

func newGroupCallsTestServer(t *testing.T) (huma.API, *store.Store, *model.User, *model.User, string) { //nolint:ireturn // huma.API is the required interface
	t.Helper()

	st := newTestStore(t)
	cfg := testAPIConfig()
	cfg.LiveKit = config.LiveKitConfig{
		Enabled:         true,
		URL:             "wss://livekit.example.com",
		APIKey:          "test-key",
		APISecret:       "0123456789abcdef0123456789abcdef",
		MaxParticipants: 16,
	}

	svc := service.New(st, cfg, newTestHub(), nil)
	svc.SetLiveKitAdmin(&fakeGroupCallAdmin{rooms: map[string][]calls.LiveKitParticipant{}})

	api := newTestAPI(newTestMux())
	api.UseMiddleware(AuthMiddleware(st))
	RegisterGroupCalls(api, svc, cfg)

	alice := createGroupCallUser(t, st, "alice")
	bob := createGroupCallUser(t, st, "bob")
	chat, err := st.CreateGroupChat(context.Background(), "team", alice.ID, []string{bob.ID}, "")
	if err != nil {
		t.Fatal(err)
	}

	return api, st, alice, bob, chat.ID
}

func TestGroupCallJoinAndKeyRoutes(t *testing.T) {
	api, st, alice, bob, chatID := newGroupCallsTestServer(t)

	join := doJSON(t, api, alice.Token, http.MethodPost, "/api/chats/"+chatID+"/group-call/join", "")
	if join.Code != http.StatusOK {
		t.Fatalf("join = %d: %s", join.Code, join.Body.String())
	}

	var joined struct {
		Call       service.GroupCallView `json:"call"`
		Token      string                `json:"token"`
		LiveKitURL string                `json:"livekitUrl"` //nolint:tagliatelle // the public API spells the SFU name as one word
	}
	if err := json.Unmarshal(join.Body.Bytes(), &joined); err != nil {
		t.Fatal(err)
	}
	if joined.Call.ID == "" || joined.Call.Room != "chat:"+chatID || joined.Token == "" {
		t.Fatalf("join body = %+v", joined)
	}
	if joined.LiveKitURL != "wss://livekit.example.com" {
		t.Fatalf("livekit url = %q", joined.LiveKitURL)
	}

	active := doJSON(t, api, bob.Token, http.MethodGet, "/api/chats/"+chatID+"/group-call", "")
	if active.Code != http.StatusOK {
		t.Fatalf("active = %d: %s", active.Code, active.Body.String())
	}
	var activeBody struct {
		Call *service.GroupCallView `json:"call"`
	}
	if err := json.Unmarshal(active.Body.Bytes(), &activeBody); err != nil {
		t.Fatal(err)
	}
	if activeBody.Call == nil || activeBody.Call.ID != joined.Call.ID {
		t.Fatalf("active body = %s", active.Body.String())
	}

	byID := doJSON(t, api, bob.Token, http.MethodGet, "/api/group-calls/"+joined.Call.ID, "")
	if byID.Code != http.StatusOK {
		t.Fatalf("by id = %d: %s", byID.Code, byID.Body.String())
	}

	envelopes := `[{"deviceId":"device-1","ciphertext":"abc"}]`
	put := doJSON(t, api, alice.Token, http.MethodPut, "/api/group-calls/"+joined.Call.ID+"/key",
		`{"version":1,"envelopes":`+envelopes+`}`)
	if put.Code != http.StatusOK {
		t.Fatalf("put key = %d: %s", put.Code, put.Body.String())
	}

	got := doJSON(t, api, bob.Token, http.MethodGet, "/api/group-calls/"+joined.Call.ID+"/key", "")
	if got.Code != http.StatusOK {
		t.Fatalf("get key = %d: %s", got.Code, got.Body.String())
	}
	var key struct {
		Version   int             `json:"version"`
		Envelopes json.RawMessage `json:"envelopes"`
	}
	if err := json.Unmarshal(got.Body.Bytes(), &key); err != nil {
		t.Fatal(err)
	}
	if key.Version != 1 || string(key.Envelopes) != envelopes {
		t.Fatalf("key body = %s", got.Body.String())
	}

	stale := doJSON(t, api, alice.Token, http.MethodPut, "/api/group-calls/"+joined.Call.ID+"/key",
		`{"version":1,"envelopes":[]}`)
	if stale.Code != http.StatusConflict {
		t.Fatalf("stale = %d: %s", stale.Code, stale.Body.String())
	}
	if code := errorCode(t, stale.Body.Bytes()); code != "group-call-key-stale" {
		t.Fatalf("stale code = %q", code)
	}

	// The call view survives a direct store read, so the route is not serving
	// a value invented by the handler.
	if call, ok := st.GetActiveGroupCall(context.Background(), chatID); !ok || call.ID != joined.Call.ID {
		t.Fatalf("stored call = %+v, %v", call, ok)
	}
}

func TestGroupCallRoutesRejectNonMemberAndUnavailableRemoteJoin(t *testing.T) {
	api, st, alice, _, chatID := newGroupCallsTestServer(t)
	ctx := context.Background()

	carol := createGroupCallUser(t, st, "carol")
	if resp := doJSON(t, api, carol.Token, http.MethodPost, "/api/chats/"+chatID+"/group-call/join", ""); resp.Code != http.StatusForbidden {
		t.Fatalf("non-member join = %d: %s", resp.Code, resp.Body.String())
	}

	// A remote chat is proxied to its owner. This test server has no
	// federation client, so the proxy cannot be built and reports that the
	// owner is unreachable instead of the old local-only rejection.
	remote := &model.Chat{
		ID: "remote", Type: "group", Members: []string{alice.ID, "bob:other.test"},
		RemoteServer: "other.test", CreatedAt: time.Now().UTC(),
	}
	if err := st.CreateRemoteChat(ctx, remote); err != nil {
		t.Fatal(err)
	}
	resp := doJSON(t, api, alice.Token, http.MethodPost, "/api/chats/"+remote.ID+"/group-call/join", "")
	if resp.Code != http.StatusServiceUnavailable {
		t.Fatalf("remote join = %d: %s", resp.Code, resp.Body.String())
	}
	if code := errorCode(t, resp.Body.Bytes()); code != "group-call-not-federated" {
		t.Fatalf("remote code = %q", code)
	}
}

func TestGroupCallRoutesRequireAuthorization(t *testing.T) {
	api, st, alice, _, chatID := newGroupCallsTestServer(t)
	if st == nil || alice == nil {
		t.Fatal("test server did not create the store and the user")
	}

	resp := doJSON(t, api, "", http.MethodPost, "/api/chats/"+chatID+"/group-call/join", "")
	if resp.Code != http.StatusUnauthorized {
		t.Fatalf("unauthorized = %d: %s", resp.Code, resp.Body.String())
	}
}

func TestGroupCallKeyRejectsMalformedEnvelopes(t *testing.T) {
	api, _, alice, _, chatID := newGroupCallsTestServer(t)

	joined := doJSON(t, api, alice.Token, http.MethodPost, "/api/chats/"+chatID+"/group-call/join", "")
	var join struct {
		Call service.GroupCallView `json:"call"`
	}
	if err := json.Unmarshal(joined.Body.Bytes(), &join); err != nil {
		t.Fatal(err)
	}

	resp := doJSON(t, api, alice.Token, http.MethodPut, "/api/group-calls/"+join.Call.ID+"/key",
		`{"version":1,"envelopes":{"not":"an array"}}`)
	if resp.Code != http.StatusBadRequest {
		t.Fatalf("malformed = %d: %s", resp.Code, resp.Body.String())
	}
}

func errorCode(t *testing.T, body []byte) string {
	t.Helper()

	var payload struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatal(err)
	}

	return payload.Code
}

func TestLiveKitWebhookVerifiesSignature(t *testing.T) {
	api, st, alice, _, _ := newGroupCallsTestServer(t)
	if st == nil || alice == nil {
		t.Fatal("test server did not create the store and the user")
	}

	body := `{"event":"room_finished","room":{"name":"chat:missing"}}`

	unsigned := doJSON(t, api, "", http.MethodPost, "/api/livekit/webhook", body)
	if unsigned.Code != http.StatusUnauthorized {
		t.Fatalf("unsigned webhook = %d: %s", unsigned.Code, unsigned.Body.String())
	}

	sum := sha256.Sum256([]byte(body))
	token, err := auth.NewAccessToken("test-key", "0123456789abcdef0123456789abcdef").
		SetIdentity("livekit").
		SetValidFor(time.Minute).
		SetSha256(base64.StdEncoding.EncodeToString(sum[:])).
		ToJWT()
	if err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/livekit/webhook", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	// LiveKit sends the raw JWT, not a Bearer credential.
	req.Header.Set("Authorization", token)
	rec := httptest.NewRecorder()
	api.Adapter().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("signed webhook = %d: %s", rec.Code, rec.Body.String())
	}
}

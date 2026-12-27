package transport

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"fast_chat/calls"
	"fast_chat/config"
	"fast_chat/federation"
	"fast_chat/model"
	"fast_chat/service"
	"fast_chat/sse"
	"fast_chat/store"
)

func newFederatedGroupCallsTestServerWithHub(t *testing.T, server string) (huma.API, *store.Store, *service.Service, *sse.Hub) { //nolint:ireturn // huma.API is the required interface
	t.Helper()

	st := newTestStore(t)
	hub := newTestHub()
	svc := newTestService(st, hub)

	api := newTestAPI(newTestMux())
	api.UseMiddleware(func(ctx huma.Context, next func(huma.Context)) {
		next(huma.WithValue(ctx, federatedServerKey{}, server))
	})
	registerFederatedGroupCalls(api, st, svc)

	return api, st, svc, hub
}

func newFederatedGroupCallsTestServer(t *testing.T, server string) (huma.API, *store.Store, *service.Service) { //nolint:ireturn // huma.API is the required interface
	t.Helper()

	api, st, svc, _ := newFederatedGroupCallsTestServerWithHub(t, server)

	return api, st, svc
}

// newFederatedGroupCallsLiveKitTestServer enables the SFU so the owner-side
// join can mint a token end to end.
func newFederatedGroupCallsLiveKitTestServer(t *testing.T, server string) (huma.API, *store.Store) { //nolint:ireturn // huma.API is the required interface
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
	api.UseMiddleware(func(ctx huma.Context, next func(huma.Context)) {
		next(huma.WithValue(ctx, federatedServerKey{}, server))
	})
	registerFederatedGroupCalls(api, st, svc)

	return api, st
}

// createFederatedGroupChat creates a locally owned group with one remote
// member, so the owner routes can be exercised.
func createFederatedGroupChat(t *testing.T, st *store.Store) string {
	t.Helper()

	alice := createGroupCallUser(t, st, "alice")
	chat, err := st.CreateGroupChat(context.Background(), "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}

	return chat.ID
}

// createLocalGroupChat creates another locally owned group without a users
// row, for tests that need more than one owner chat.
func createLocalGroupChat(t *testing.T, st *store.Store) string {
	t.Helper()

	chat, err := st.CreateGroupChat(context.Background(), "team", "alice:localhost:8080",
		[]string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}

	return chat.ID
}

// seedOwnerGroupCall starts an active call in a locally owned chat.
func seedOwnerGroupCall(t *testing.T, st *store.Store, chatID, callID string) {
	t.Helper()

	chat, ok := st.GetChat(context.Background(), chatID)
	if !ok {
		t.Fatalf("chat %q is missing", chatID)
	}
	if _, _, err := st.CreateGroupCall(context.Background(), chatID, chat.OwnerID, callID, callID+"-card"); err != nil {
		t.Fatal(err)
	}
}

// seedReplicaChat creates a replica chat owned by server.
func seedReplicaChat(t *testing.T, st *store.Store, chatID, server string) {
	t.Helper()

	chat := &model.Chat{
		ID: chatID, Type: chatTypeGroup, Name: "team",
		Members:      []string{"alice:localhost:8080", "bob:" + server},
		RemoteServer: server, CreatedAt: time.Now().UTC(),
	}
	if err := st.CreateRemoteChat(context.Background(), chat); err != nil {
		t.Fatal(err)
	}
}

// seedReplicaGroupCall creates a replica chat owned by server and an active
// call replica in it.
func seedReplicaGroupCall(t *testing.T, st *store.Store, chatID, callID, server string) {
	t.Helper()

	seedReplicaChat(t, st, chatID, server)

	if err := st.UpsertFederatedGroupCall(context.Background(), &model.GroupCall{
		ID: callID, ChatID: chatID, Room: "chat:" + chatID,
		StartedBy: "bob:" + server, StartedAt: time.Now().UTC().Add(-time.Minute),
		Status: model.GroupCallStatusActive, OwnerServer: server,
	}); err != nil {
		t.Fatal(err)
	}
}

// subscribeTransportSSE registers an authorized hub connection for userID.
func subscribeTransportSSE(t *testing.T, hub *sse.Hub, userID string) chan sse.Event {
	t.Helper()

	connID := "conn-" + userID
	hub.Register(connID)

	if err := hub.AuthenticateSession(connID, userID, "", time.Now().Add(time.Hour)); err != nil {
		t.Fatalf("Authenticate(%s): %v", userID, err)
	}

	return hub.GetConnection(connID).Channel
}

func TestFederatedGroupCallJoinRequiresOwnerAndPeerDomain(t *testing.T) {
	api, st, _ := newFederatedGroupCallsTestServer(t, "remote.test")
	chatID := createFederatedGroupChat(t, st)
	body := `{"userId":"bob:remote.test","displayName":"Bob"}`

	rec := doFedJSON(t, api, http.MethodPost, "/api/federated/groups/"+chatID+"/call/join", body)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("join without livekit = %d: %s", rec.Code, rec.Body.String())
	}

	foreign := `{"userId":"bob:other.test","displayName":"Bob"}`
	rec = doFedJSON(t, api, http.MethodPost, "/api/federated/groups/"+chatID+"/call/join", foreign)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("foreign domain = %d: %s", rec.Code, rec.Body.String())
	}

	emptyPeerAPI, emptyPeerStore, _ := newFederatedGroupCallsTestServer(t, "")
	emptyPeerChatID := createLocalGroupChat(t, emptyPeerStore)
	rec = doFedJSON(t, emptyPeerAPI, http.MethodPost, "/api/federated/groups/"+emptyPeerChatID+"/call/join", body)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("empty peer join = %d: %s", rec.Code, rec.Body.String())
	}
}

func TestFederatedGroupCallJoinSucceeds(t *testing.T) {
	api, st := newFederatedGroupCallsLiveKitTestServer(t, "remote.test")
	chatID := createFederatedGroupChat(t, st)

	rec := doFedJSON(t, api, http.MethodPost, "/api/federated/groups/"+chatID+"/call/join",
		`{"userId":"bob:remote.test","displayName":"Bob"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("join = %d: %s", rec.Code, rec.Body.String())
	}

	var out struct {
		Call       service.GroupCallView `json:"call"`
		Token      string                `json:"token"`
		LiveKitURL string                `json:"livekitUrl"` //nolint:tagliatelle // the public API spells the SFU name as one word
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Call.ID == "" || out.Call.ChatID != chatID || out.Call.Status != model.GroupCallStatusActive {
		t.Fatalf("join call = %+v", out.Call)
	}
	if out.Token == "" {
		t.Fatal("join token is empty")
	}
	if out.LiveKitURL != "wss://livekit.example.com" {
		t.Fatalf("livekit url = %q", out.LiveKitURL)
	}
}

func TestFederatedGroupCallJoinRejectsNonMember(t *testing.T) {
	api, st, _ := newFederatedGroupCallsTestServer(t, "remote.test")
	chatID := createFederatedGroupChat(t, st)

	rec := doFedJSON(t, api, http.MethodPost, "/api/federated/groups/"+chatID+"/call/join",
		`{"userId":"mallory:remote.test","displayName":"Mallory"}`)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("non-member join = %d: %s", rec.Code, rec.Body.String())
	}
}

func TestFederatedGroupCallJoinRejectsReplicaChat(t *testing.T) {
	api, st, _ := newFederatedGroupCallsTestServer(t, "remote.test")
	seedReplicaGroupCall(t, st, "chat-replica", "call-1", "remote.test")

	rec := doFedJSON(t, api, http.MethodPost, "/api/federated/groups/chat-replica/call/join",
		`{"userId":"bob:remote.test","displayName":"Bob"}`)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("replica join = %d: %s", rec.Code, rec.Body.String())
	}
}

func TestFederatedGroupCallReadAuthMatrix(t *testing.T) {
	api, st, _ := newFederatedGroupCallsTestServer(t, "remote.test")
	chatID := createFederatedGroupChat(t, st)
	seedOwnerGroupCall(t, st, chatID, "call-1")

	rec := doFedJSON(t, api, http.MethodGet,
		"/api/federated/groups/"+chatID+"/call?userId=bob:remote.test", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("member read = %d: %s", rec.Code, rec.Body.String())
	}

	var body struct {
		Call *service.GroupCallView `json:"call"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Call == nil || body.Call.ID != "call-1" {
		t.Fatalf("read body = %s", rec.Body.String())
	}

	cases := []struct {
		name string
		path string
		want int
	}{
		{"missing chat", "/api/federated/groups/missing/call?userId=bob:remote.test", http.StatusNotFound},
		{"non-member", "/api/federated/groups/" + chatID + "/call?userId=mallory:remote.test", http.StatusForbidden},
		{"foreign domain", "/api/federated/groups/" + chatID + "/call?userId=bob:other.test", http.StatusForbidden},
	}
	for _, c := range cases {
		rec := doFedJSON(t, api, http.MethodGet, c.path, "")
		if rec.Code != c.want {
			t.Errorf("%s: got %d, want %d: %s", c.name, rec.Code, c.want, rec.Body.String())
		}
	}

	seedReplicaGroupCall(t, st, "chat-replica", "call-replica", "remote.test")
	rec = doFedJSON(t, api, http.MethodGet,
		"/api/federated/groups/chat-replica/call?userId=bob:remote.test", "")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("replica read = %d: %s", rec.Code, rec.Body.String())
	}

	emptyPeerAPI, emptyPeerStore, _ := newFederatedGroupCallsTestServer(t, "")
	emptyPeerChatID := createLocalGroupChat(t, emptyPeerStore)
	rec = doFedJSON(t, emptyPeerAPI, http.MethodGet,
		"/api/federated/groups/"+emptyPeerChatID+"/call?userId=bob:remote.test", "")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("empty peer read = %d: %s", rec.Code, rec.Body.String())
	}

	// A chat without an active call is a successful empty read, not an error.
	emptyCallChatID := createLocalGroupChat(t, st)
	rec = doFedJSON(t, api, http.MethodGet,
		"/api/federated/groups/"+emptyCallChatID+"/call?userId=bob:remote.test", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("empty read = %d: %s", rec.Code, rec.Body.String())
	}
	var empty struct {
		Call *service.GroupCallView `json:"call"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &empty); err != nil {
		t.Fatal(err)
	}
	if empty.Call != nil {
		t.Fatalf("empty read returned a call: %s", rec.Body.String())
	}
}

// groupCallEventBody builds a full owner event payload. The wire body has to
// carry every required GroupCallView field: the owner sends its complete view,
// and Huma rejects a partial one before the handler runs.
func groupCallEventBody(eventType, chatID, callID, startedBy, status string) string {
	view := `{` +
		`"id":"` + callID + `",` +
		`"chatId":"` + chatID + `",` +
		`"room":"chat:` + chatID + `",` +
		`"startedBy":"` + startedBy + `",` +
		`"status":"` + status + `",` +
		`"startedAt":"` + time.Now().UTC().Format(time.RFC3339) + `",` +
		`"participantCount":2,` +
		`"peakParticipants":3,` +
		`"participantIds":["alice:localhost:8080","bob:remote.test"]` +
		`}`

	return `{"type":"` + eventType + `","call":` + view + `}`
}

func TestFederatedGroupCallEventRequiresOwnerPeer(t *testing.T) {
	api, st, _ := newFederatedGroupCallsTestServer(t, "remote.test")
	seedReplicaGroupCall(t, st, "chat-1", "call-1", "remote.test")

	body := groupCallEventBody("updated", "chat-1", "call-1", "bob:remote.test", model.GroupCallStatusActive)

	rec := doFedJSON(t, api, http.MethodPost, "/api/federated/groups/chat-1/call/events", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("owner event = %d: %s", rec.Code, rec.Body.String())
	}
	call, ok := st.GetGroupCall(context.Background(), "call-1")
	if !ok || call.Status != model.GroupCallStatusActive {
		t.Fatalf("replica event was not stored: %+v", call)
	}
	if call.PeakParticipants != 3 {
		t.Fatalf("peak participants = %d, want 3", call.PeakParticipants)
	}
	if !slices.Equal(call.ParticipantIDs, []string{"alice:localhost:8080", "bob:remote.test"}) {
		t.Fatalf("participant ids = %v", call.ParticipantIDs)
	}

	rec = doFedJSON(t, api, http.MethodPost, "/api/federated/groups/missing/call/events", body)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing chat = %d: %s", rec.Code, rec.Body.String())
	}
}

func TestFederatedGroupCallEventRejectsWrongPeerAndOwnerChat(t *testing.T) {
	api, st, _ := newFederatedGroupCallsTestServer(t, "other.test")
	seedReplicaGroupCall(t, st, "chat-replica", "call-1", "remote.test")
	body := groupCallEventBody("updated", "chat-replica", "call-1", "bob:remote.test", model.GroupCallStatusActive)

	rec := doFedJSON(t, api, http.MethodPost, "/api/federated/groups/chat-replica/call/events", body)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("wrong peer = %d: %s", rec.Code, rec.Body.String())
	}

	api, st, _ = newFederatedGroupCallsTestServer(t, "remote.test")
	chatID := createFederatedGroupChat(t, st)
	seedOwnerGroupCall(t, st, chatID, "call-owner")
	ownerBody := groupCallEventBody("updated", chatID, "call-owner", "alice:localhost:8080", model.GroupCallStatusActive)
	rec = doFedJSON(t, api, http.MethodPost, "/api/federated/groups/"+chatID+"/call/events", ownerBody)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("owner chat event = %d: %s", rec.Code, rec.Body.String())
	}
}

func TestFederatedGroupCallEventRejectsInvalidEvent(t *testing.T) {
	api, st, _ := newFederatedGroupCallsTestServer(t, "remote.test")
	seedReplicaGroupCall(t, st, "chat-1", "call-1", "remote.test")

	bodies := []string{
		groupCallEventBody("bogus", "chat-1", "call-1", "bob:remote.test", model.GroupCallStatusActive),
		groupCallEventBody("updated", "chat-1", "call-1", "bob:remote.test", model.GroupCallStatusEnded),
		groupCallEventBody("updated", "chat-1", "call-1", "mallory:other.test", model.GroupCallStatusActive),
	}
	for _, body := range bodies {
		rec := doFedJSON(t, api, http.MethodPost, "/api/federated/groups/chat-1/call/events", body)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("invalid event = %d: %s", rec.Code, rec.Body.String())
		}
		var out struct {
			Code string `json:"code"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		if out.Code != "invalid-group-call-event" {
			t.Fatalf("invalid event code = %q: %s", out.Code, rec.Body.String())
		}
	}
}

func TestFederatedGroupChatHelpersCarryNonGroupCode(t *testing.T) {
	st := newTestStore(t)
	ctx := context.Background()
	alice := createGroupCallUser(t, st, "alice")
	bob := createGroupCallUser(t, st, "bob")
	chat, err := st.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	for _, check := range []func() error{
		func() error { return federatedOwnerGroupChat(ctx, st, chat.ID) },
		func() error {
			_, err := federatedReplicaGroupChat(ctx, st, chat.ID)
			return err
		},
	} {
		err := check()
		var statusErr *statusError
		if !errors.As(err, &statusErr) {
			t.Fatalf("error = %v, want *statusError", err)
		}
		if statusErr.ErrorCode != "group-call-not-group" {
			t.Fatalf("code = %q, want group-call-not-group", statusErr.ErrorCode)
		}
	}
}

func TestFederatedGroupCallEventRejectsChatMismatch(t *testing.T) {
	api, st, _ := newFederatedGroupCallsTestServer(t, "remote.test")
	seedReplicaGroupCall(t, st, "chat-1", "call-1", "remote.test")
	seedReplicaChat(t, st, "chat-other", "remote.test")

	body := groupCallEventBody("updated", "chat-other", "call-1", "bob:remote.test", model.GroupCallStatusActive)
	rec := doFedJSON(t, api, http.MethodPost, "/api/federated/groups/chat-1/call/events", body)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("chat mismatch = %d: %s", rec.Code, rec.Body.String())
	}

	var out struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Code != "invalid-group-call-event" {
		t.Fatalf("chat mismatch code = %q: %s", out.Code, rec.Body.String())
	}
}

func TestFederatedGroupCallKeyOwnerRoundTrip(t *testing.T) {
	api, st, _ := newFederatedGroupCallsTestServer(t, "remote.test")
	chatID := createFederatedGroupChat(t, st)
	seedOwnerGroupCall(t, st, chatID, "call-1")
	if err := st.SetGroupCallRekeyBy(context.Background(), "call-1", "bob:remote.test"); err != nil {
		t.Fatal(err)
	}

	put := `{"userId":"bob:remote.test","version":1,"envelopes":[{"to":"bob:remote.test","box":"abc"}]}`
	rec := doFedJSON(t, api, http.MethodPut, "/api/federated/group-calls/call-1/key", put)
	if rec.Code != http.StatusOK {
		t.Fatalf("put key = %d: %s", rec.Code, rec.Body.String())
	}

	rec = doFedJSON(t, api, http.MethodGet,
		"/api/federated/group-calls/call-1/key?userId=bob:remote.test", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("get key = %d: %s", rec.Code, rec.Body.String())
	}

	var out struct {
		Version   int             `json:"version"`
		Envelopes json.RawMessage `json:"envelopes"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Version != 1 || string(out.Envelopes) != `[{"to":"bob:remote.test","box":"abc"}]` {
		t.Fatalf("key body = %s", rec.Body.String())
	}
}

func TestFederatedGroupCallKeyWithoutVersionIs404(t *testing.T) {
	api, st, _ := newFederatedGroupCallsTestServer(t, "remote.test")
	chatID := createFederatedGroupChat(t, st)
	seedOwnerGroupCall(t, st, chatID, "call-1")

	rec := doFedJSON(t, api, http.MethodGet,
		"/api/federated/group-calls/call-1/key?userId=bob:remote.test", "")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("get missing key = %d: %s", rec.Code, rec.Body.String())
	}

	var out struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Code != "group-call-key-not-found" {
		t.Fatalf("missing key code = %q: %s", out.Code, rec.Body.String())
	}
}

func TestFederatedGroupCallKeyValidation(t *testing.T) {
	api, st, _ := newFederatedGroupCallsTestServer(t, "remote.test")
	chatID := createFederatedGroupChat(t, st)
	seedOwnerGroupCall(t, st, chatID, "call-1")

	rec := doFedJSON(t, api, http.MethodPut, "/api/federated/group-calls/call-1/key",
		`{"userId":"bob:remote.test","version":0,"envelopes":[]}`)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("put version 0 = %d: %s", rec.Code, rec.Body.String())
	}

	seedReplicaGroupCall(t, st, "chat-replica", "call-replica", "remote.test")
	rec = doFedJSON(t, api, http.MethodPost, "/api/federated/group-calls/call-replica/key-event",
		`{"chatId":"chat-replica","version":0,"envelopes":[]}`)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("key event version 0 = %d: %s", rec.Code, rec.Body.String())
	}
}

func TestFederatedGroupCallKeyAuthMatrix(t *testing.T) {
	api, st, _ := newFederatedGroupCallsTestServer(t, "remote.test")
	chatID := createFederatedGroupChat(t, st)
	seedOwnerGroupCall(t, st, chatID, "call-1")

	cases := []struct {
		name   string
		method string
		path   string
		body   string
		want   int
	}{
		{
			"non-member", http.MethodGet,
			"/api/federated/group-calls/call-1/key?userId=mallory:remote.test", "", http.StatusForbidden,
		},
		{
			"foreign domain", http.MethodPut,
			"/api/federated/group-calls/call-1/key",
			`{"userId":"bob:other.test","version":1,"envelopes":[]}`, http.StatusForbidden,
		},
		{
			"missing call", http.MethodGet,
			"/api/federated/group-calls/missing/key?userId=bob:remote.test", "", http.StatusNotFound,
		},
	}
	for _, c := range cases {
		rec := doFedJSON(t, api, c.method, c.path, c.body)
		if rec.Code != c.want {
			t.Errorf("%s: got %d, want %d: %s", c.name, rec.Code, c.want, rec.Body.String())
		}
	}

	seedReplicaGroupCall(t, st, "chat-replica", "call-replica", "remote.test")
	rec := doFedJSON(t, api, http.MethodGet,
		"/api/federated/group-calls/call-replica/key?userId=bob:remote.test", "")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("replica key read = %d: %s", rec.Code, rec.Body.String())
	}
}

func TestFederatedGroupCallKeyEventReplicaAuthMatrix(t *testing.T) {
	api, st, _ := newFederatedGroupCallsTestServer(t, "remote.test")
	seedReplicaGroupCall(t, st, "chat-replica", "call-1", "remote.test")
	body := `{"chatId":"chat-replica","version":1,"envelopes":[{"to":"bob:remote.test"}]}`

	rec := doFedJSON(t, api, http.MethodPost, "/api/federated/group-calls/call-1/key-event", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("key event = %d: %s", rec.Code, rec.Body.String())
	}

	rec = doFedJSON(t, api, http.MethodPost, "/api/federated/group-calls/missing/key-event", body)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing call = %d: %s", rec.Code, rec.Body.String())
	}

	seedReplicaChat(t, st, "chat-other", "remote.test")
	rec = doFedJSON(t, api, http.MethodPost, "/api/federated/group-calls/call-1/key-event",
		`{"chatId":"chat-other","version":1,"envelopes":[]}`)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("chat/call mismatch = %d: %s", rec.Code, rec.Body.String())
	}

	wrongPeerAPI, wrongPeerStore, _ := newFederatedGroupCallsTestServer(t, "other.test")
	seedReplicaGroupCall(t, wrongPeerStore, "chat-replica", "call-1", "remote.test")
	wrongPeerBody := `{"chatId":"chat-replica","version":1,"envelopes":[]}`
	rec = doFedJSON(t, wrongPeerAPI, http.MethodPost, "/api/federated/group-calls/call-1/key-event", wrongPeerBody)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("wrong peer key event = %d: %s", rec.Code, rec.Body.String())
	}

	ownerAPI, ownerStore, _ := newFederatedGroupCallsTestServer(t, "remote.test")
	ownerChatID := createFederatedGroupChat(t, ownerStore)
	seedOwnerGroupCall(t, ownerStore, ownerChatID, "call-owner")
	ownerBody := `{"chatId":"` + ownerChatID + `","version":1,"envelopes":[]}`
	rec = doFedJSON(t, ownerAPI, http.MethodPost, "/api/federated/group-calls/call-owner/key-event", ownerBody)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("owner chat key event = %d: %s", rec.Code, rec.Body.String())
	}

	// An empty peer must fail closed: it would otherwise match a locally owned
	// chat, whose RemoteServer is also empty.
	unauthenticatedAPI, unauthenticatedStore, _ := newFederatedGroupCallsTestServer(t, "")
	unauthenticatedChatID := createFederatedGroupChat(t, unauthenticatedStore)
	seedOwnerGroupCall(t, unauthenticatedStore, unauthenticatedChatID, "call-unauthenticated")
	unauthenticatedBody := `{"chatId":"` + unauthenticatedChatID + `","version":1,"envelopes":[]}`
	rec = doFedJSON(t, unauthenticatedAPI, http.MethodPost,
		"/api/federated/group-calls/call-unauthenticated/key-event", unauthenticatedBody)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("empty peer key event = %d: %s", rec.Code, rec.Body.String())
	}
}

func TestFederatedGroupCallKeyEventRelaysToMembers(t *testing.T) {
	api, st, _, hub := newFederatedGroupCallsTestServerWithHub(t, "remote.test")
	seedReplicaGroupCall(t, st, "chat-replica", "call-1", "remote.test")

	aliceEvents := subscribeTransportSSE(t, hub, "alice:localhost:8080")
	bobEvents := subscribeTransportSSE(t, hub, "bob:remote.test")

	body := `{"chatId":"chat-replica","version":2,"envelopes":[{"to":"bob:remote.test"}]}`
	rec := doFedJSON(t, api, http.MethodPost, "/api/federated/group-calls/call-1/key-event", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("key event = %d: %s", rec.Code, rec.Body.String())
	}

	for name, events := range map[string]chan sse.Event{
		"alice": aliceEvents,
		"bob":   bobEvents,
	} {
		select {
		case event := <-events:
			if event.Event != "group_call_key" {
				t.Fatalf("%s event = %q, want group_call_key", name, event.Event)
			}
		case <-time.After(time.Second):
			t.Fatalf("%s did not receive the relayed key event", name)
		}
	}
}

func TestFederatedGroupCallRejectsPreV3Protocol(t *testing.T) {
	ts := newDomainTestServer(t)
	uri := "/api/federated/groups/missing/call?userId=alice:localhost:8080"

	sign := func(protocol int, nonce string) *http.Request {
		timestamp := time.Now().Unix()
		signature, err := ts.Fed.Sign(ts.Fed.ServerDomain(), http.MethodGet, uri, nil, timestamp, nonce)
		if err != nil {
			t.Fatal(err)
		}

		req := bearerReq(t, http.MethodGet, uri, "", "")
		req.Header.Set("X-Federation-Server", ts.Fed.ServerDomain())
		req.Header.Set(federation.ProtocolHeader, strconv.Itoa(protocol))
		req.Header.Set("X-Federation-Signature", signature)
		req.Header.Set("X-Federation-Timestamp", strconv.FormatInt(timestamp, 10))
		req.Header.Set(federation.NonceHeader, nonce)

		return req
	}

	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, sign(2, "fed-group-call-v2"))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("protocol v2 = %d, want 401: %s", rec.Code, rec.Body.String())
	}

	// The current protocol reaches the operation: the missing chat is a 404,
	// not a transport-level refusal.
	rec = httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, sign(federation.CurrentProtocolVersion, "fed-group-call-v3"))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("protocol v3 = %d, want 404: %s", rec.Code, rec.Body.String())
	}
}

package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"
	"time"

	"fast_chat/calls"
	"fast_chat/config"
	"fast_chat/federation"
	"fast_chat/model"
)

func TestPutGroupCallKeyFederatesOwnerVersion(t *testing.T) {
	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	s.SetLiveKitAdmin(&fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}})
	fed := &fakeFed{}
	s.SetFederationClient(fed)

	ctx := context.Background()
	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.repos.Chats.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	join, err := s.JoinFederatedGroupCall(ctx, "remote.test", "bob:remote.test", chat.ID, "Bob")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.SetGroupCallRekeyBy(ctx, join.Call.ID, alice.ID); err != nil {
		t.Fatal(err)
	}

	if err := s.PutGroupCallKey(ctx, alice.ID, join.Call.ID, 1, `[{"keyId":"alice:localhost:8080"}]`); err != nil {
		t.Fatal(err)
	}
	method, urlStr, body := fed.lastRequest()
	if method != http.MethodPost || urlStr != "https://remote.test/api/federated/group-calls/"+join.Call.ID+"/key-event" {
		t.Fatalf("request = %s %s", method, urlStr)
	}
	payload := body.(map[string]any)
	if payload["version"] != 1 {
		t.Fatalf("payload = %+v", payload)
	}
}

func TestPutGroupCallKeyFederatesDurably(t *testing.T) {
	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	s.SetLiveKitAdmin(&fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}})

	ctx := context.Background()
	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.repos.Chats.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	join, err := s.JoinFederatedGroupCall(ctx, "remote.test", "bob:remote.test", chat.ID, "Bob")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.SetGroupCallRekeyBy(ctx, join.Call.ID, alice.ID); err != nil {
		t.Fatal(err)
	}

	// Attach after the join so only the key-event is counted.
	fed := &postRecordingFed{}
	s.SetFederationClient(fed)

	envelopes := `[{"keyId":"alice:localhost:8080"}]`
	if err := s.PutGroupCallKey(ctx, alice.ID, join.Call.ID, 1, envelopes); err != nil {
		t.Fatal(err)
	}

	posts, requests := fed.counts()
	if posts != 1 || requests != 0 {
		t.Fatalf("posts = %d, requests = %d, want one durable key event", posts, requests)
	}
	post := fed.lastPost()
	if post.method != http.MethodPost || post.remoteServer != "remote.test" ||
		post.path != "/api/federated/group-calls/"+join.Call.ID+"/key-event" {

		t.Fatalf("post = %+v", post)
	}
	payload := post.body.(map[string]any)
	if payload["chatId"] != chat.ID || payload["version"] != 1 {
		t.Fatalf("payload = %+v", payload)
	}
	if string(payload["envelopes"].(json.RawMessage)) != envelopes {
		t.Fatalf("envelopes = %#v", payload["envelopes"])
	}
}

func TestPutGroupCallKeyProxiesReplicaToOwner(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	ctx := context.Background()

	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chatID, Room: liveKitRoom(chatID),
		StartedBy: "alice:remote.test", StartedAt: time.Now().UTC(),
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	envelopes := `[{"keyId":"bob:localhost:8080"}]`
	if err := s.PutGroupCallKey(ctx, "bob:localhost:8080", "call-1", 3, envelopes); err != nil {
		t.Fatal(err)
	}

	method, urlStr, body := fed.lastRequest()
	if method != http.MethodPut || urlStr != "https://remote.test/api/federated/group-calls/call-1/key" {
		t.Fatalf("request = %s %s", method, urlStr)
	}
	payload := body.(map[string]any)
	if payload["userId"] != "bob:localhost:8080" || payload["version"] != 3 {
		t.Fatalf("payload = %+v", payload)
	}
	if _, ok := s.repos.GroupCalls.LatestGroupCallKey(ctx, "call-1"); ok {
		t.Fatal("the replica stored a local key instead of proxying it")
	}
}

func TestLatestGroupCallKeyProxiesReplica(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(context.Background(), &model.GroupCall{
		ID: "call-1", ChatID: chatID, Room: "chat:" + chatID,
		StartedBy: "bob:localhost:8080", StartedAt: time.Now().UTC(),
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}
	fed.responseBody = []byte(`{"version":2,"envelopes":[{"keyId":"bob:localhost:8080"}]}`)

	key, err := s.LatestGroupCallKey(context.Background(), "bob:localhost:8080", "call-1")
	if err != nil {
		t.Fatal(err)
	}
	if key.Version != 2 || key.Envelopes == "" {
		t.Fatalf("key = %+v", key)
	}
	method, urlStr, _ := fed.lastRequest()
	if method != http.MethodGet || urlStr != "https://remote.test/api/federated/group-calls/call-1/key?userId=bob%3Alocalhost%3A8080" {
		t.Fatalf("request = %s %s", method, urlStr)
	}
}

func TestLatestGroupCallKeyProxiesNotFound(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	ctx := context.Background()
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chatID, Room: "chat:" + chatID,
		StartedBy: "bob:localhost:8080", StartedAt: time.Now().UTC(),
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}
	// The owner answers a missing key with a plain 404 and no error code.
	fed.err = &federation.StatusError{Status: http.StatusNotFound}

	if _, err := s.LatestGroupCallKey(ctx, "bob:localhost:8080", "call-1"); !errors.Is(err, ErrGroupCallKeyNotFound) {
		t.Fatalf("error = %v, want ErrGroupCallKeyNotFound", err)
	}
}

func TestPutGroupCallKeyProxiesStale(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	ctx := context.Background()
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chatID, Room: "chat:" + chatID,
		StartedBy: "bob:localhost:8080", StartedAt: time.Now().UTC(),
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}
	fed.err = &federation.StatusError{
		Status: http.StatusConflict, Body: `{"code":"group-call-key-stale"}`,
	}

	err := s.PutGroupCallKey(ctx, "bob:localhost:8080", "call-1", 3, `[{"keyId":"bob:localhost:8080"}]`)
	if !errors.Is(err, ErrGroupCallKeyStale) {
		t.Fatalf("error = %v, want ErrGroupCallKeyStale", err)
	}
}

func TestApplyFederatedGroupCallKeyEventRelays(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: time.Now().UTC(),
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	envelopes := json.RawMessage(`[{"keyId":"alice:localhost:8080"}]`)
	if err := s.ApplyFederatedGroupCallKeyEvent(ctx, "remote.test", chat.ID, "call-1", 2, envelopes); err != nil {
		t.Fatal(err)
	}

	var relayed int
	for _, event := range recorder.all() {
		if event.Event.Event != eventGroupCallKey {
			continue
		}
		relayed++
		payload, ok := event.Event.Data.(groupCallKeyEvent)
		if !ok {
			t.Fatalf("payload type = %T", event.Event.Data)
		}
		if payload.CallID != "call-1" || payload.Version != 2 || string(payload.Envelopes) != string(envelopes) {
			t.Fatalf("payload = %+v", payload)
		}
	}
	if relayed != 2 {
		t.Fatalf("key events = %d, want one per member", relayed)
	}
}

func TestApplyFederatedGroupCallKeyEventValidatesPeerAndCall(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	otherChat := &model.Chat{
		ID: "chat-2", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, otherChat); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: time.Now().UTC(),
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}
	envelopes := json.RawMessage(`[{"keyId":"alice:localhost:8080"}]`)

	if err := s.ApplyFederatedGroupCallKeyEvent(ctx, "", chat.ID, "call-1", 2, envelopes); !errors.Is(err, ErrNotParticipant) {
		t.Fatalf("empty peer = %v, want ErrNotParticipant", err)
	}
	if err := s.ApplyFederatedGroupCallKeyEvent(ctx, "other.test", chat.ID, "call-1", 2, envelopes); !errors.Is(err, ErrNotParticipant) {
		t.Fatalf("foreign peer = %v, want ErrNotParticipant", err)
	}
	if err := s.ApplyFederatedGroupCallKeyEvent(ctx, "remote.test", chat.ID, "missing", 2, envelopes); !errors.Is(err, ErrGroupCallNotFound) {
		t.Fatalf("missing call = %v, want ErrGroupCallNotFound", err)
	}
	if err := s.ApplyFederatedGroupCallKeyEvent(ctx, "remote.test", otherChat.ID, "call-1", 2, envelopes); !errors.Is(err, ErrGroupCallNotFound) {
		t.Fatalf("foreign chat = %v, want ErrGroupCallNotFound", err)
	}

	if _, ok := s.repos.GroupCalls.EndGroupCall(ctx, "call-1", "empty", time.Now().UTC()); !ok {
		t.Fatal("end failed")
	}
	if err := s.ApplyFederatedGroupCallKeyEvent(ctx, "remote.test", chat.ID, "call-1", 2, envelopes); !errors.Is(err, ErrGroupCallNotActive) {
		t.Fatalf("ended call = %v, want ErrGroupCallNotActive", err)
	}
}

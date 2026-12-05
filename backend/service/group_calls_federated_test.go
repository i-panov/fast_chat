package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"sync"
	"testing"
	"time"

	"fast_chat/calls"
	"fast_chat/config"
	"fast_chat/federation"
	"fast_chat/model"
)

var errFederatedTestBoom = errors.New("boom")

// recordedFederationCall is one durable Post/Patch/Delete or one direct
// Request. The two paths differ on purpose: started/ended must use the durable
// outbox, participant updates must stay ephemeral.
type recordedFederationCall struct {
	method       string
	remoteServer string
	path         string
	body         any
}

// postRecordingFed records the durable outbox enqueue separately from direct
// requests. It implements federationEnqueuer, so queueFederation takes the
// Post/Patch/Delete path exactly like the real client.
type postRecordingFed struct {
	mu           sync.Mutex
	posts        []recordedFederationCall
	requests     []recordedFederationCall
	responseBody []byte
	err          error
}

func (f *postRecordingFed) URL(remoteServer, path string) string {
	return "https://" + remoteServer + path
}

func (f *postRecordingFed) Request(_ context.Context, method, urlStr string, body any) ([]byte, error) {
	f.mu.Lock()
	defer f.mu.Unlock()

	f.requests = append(f.requests, recordedFederationCall{method: method, path: urlStr, body: body})

	return f.responseBody, f.err
}

func (f *postRecordingFed) Post(_ context.Context, remoteServer, path string, body any) {
	f.enqueue(http.MethodPost, remoteServer, path, body)
}

func (f *postRecordingFed) Patch(_ context.Context, remoteServer, path string, body any) {
	f.enqueue(http.MethodPatch, remoteServer, path, body)
}

func (f *postRecordingFed) Delete(_ context.Context, remoteServer, path string) {
	f.enqueue(http.MethodDelete, remoteServer, path, nil)
}

func (f *postRecordingFed) enqueue(method, remoteServer, path string, body any) {
	f.mu.Lock()
	defer f.mu.Unlock()

	f.posts = append(f.posts, recordedFederationCall{
		method: method, remoteServer: remoteServer, path: path, body: body,
	})
}

func (f *postRecordingFed) counts() (int, int) {
	f.mu.Lock()
	defer f.mu.Unlock()

	return len(f.posts), len(f.requests)
}

func (f *postRecordingFed) requestCount() int {
	_, requests := f.counts()

	return requests
}

func (f *postRecordingFed) lastPost() recordedFederationCall {
	f.mu.Lock()
	defer f.mu.Unlock()

	if len(f.posts) == 0 {
		return recordedFederationCall{}
	}

	return f.posts[len(f.posts)-1]
}

func (f *postRecordingFed) lastRequest() recordedFederationCall {
	f.mu.Lock()
	defer f.mu.Unlock()

	if len(f.requests) == 0 {
		return recordedFederationCall{}
	}

	return f.requests[len(f.requests)-1]
}

func newFedGroupCallService(t *testing.T) (*Service, *fakeLiveKitAdmin, *fakeFed, string) {
	t.Helper()
	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	admin := &fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}}
	s.SetLiveKitAdmin(admin)
	fed := &fakeFed{}
	s.SetFederationClient(fed)

	ctx := context.Background()
	if _, err := s.store.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour); err != nil {
		t.Fatal(err)
	}
	chat := &model.Chat{
		ID: "chat-replica", Type: chatTypeGroup, Name: "team",
		Members:      []string{"alice:remote.test", "bob:localhost:8080"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	return s, admin, fed, chat.ID
}

func TestJoinFederatedGroupCallCreatesOwnerCall(t *testing.T) {
	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	s.SetLiveKitAdmin(&fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}})

	ctx := context.Background()
	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}

	join, err := s.JoinFederatedGroupCall(ctx, "remote.test", "bob:remote.test", chat.ID, "Bob")
	if err != nil {
		t.Fatal(err)
	}
	if join.Token == "" || join.Call.ID == "" || join.Call.Status != model.GroupCallStatusActive {
		t.Fatalf("join = %+v", join)
	}
	if join.Call.StartedBy != "bob:remote.test" {
		t.Fatalf("startedBy = %q", join.Call.StartedBy)
	}

	messages, _, _, err := s.store.GetMessagesPaginatedE(ctx, chat.ID, 10, "")
	if err != nil {
		t.Fatal(err)
	}
	var found bool
	for _, msg := range messages {
		if msg.Kind == model.MessageKindGroupCall && msg.FromNick == "Bob" {
			found = true
		}
	}
	if !found {
		t.Fatal("the federated starter nick is missing from the card")
	}
}

func TestJoinFederatedGroupCallRecreatesCardWithDisplayName(t *testing.T) {
	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	s.SetLiveKitAdmin(&fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}})

	ctx := context.Background()
	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.JoinFederatedGroupCall(ctx, "remote.test", "bob:remote.test", chat.ID, "Bob"); err != nil {
		t.Fatal(err)
	}

	messages, _, _, err := s.store.GetMessagesPaginatedE(ctx, chat.ID, 10, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) != 1 || messages[0].Kind != model.MessageKindGroupCall {
		t.Fatalf("messages = %+v", messages)
	}
	if err := s.store.DB().Where("id = ?", messages[0].ID).Delete(&model.Message{}).Error; err != nil {
		t.Fatal(err)
	}

	// Rejoining the same call recreates the lost card; the remote starter has
	// no local users row, so only the join-supplied display name is available.
	if _, err := s.JoinFederatedGroupCall(ctx, "remote.test", "bob:remote.test", chat.ID, "Bob"); err != nil {
		t.Fatal(err)
	}
	messages, _, _, err = s.store.GetMessagesPaginatedE(ctx, chat.ID, 10, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) != 1 || messages[0].FromNick != "Bob" {
		t.Fatalf("recreated card = %+v, want FromNick Bob", messages)
	}
}

func TestJoinFederatedGroupCallFallsBackToUserIDForInvalidName(t *testing.T) {
	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	s.SetLiveKitAdmin(&fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}})

	ctx := context.Background()
	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}

	join, err := s.JoinFederatedGroupCall(ctx, "remote.test", "bob:remote.test", chat.ID, "Bob\nInjected")
	if err != nil {
		t.Fatal(err)
	}
	_, grants := verifyGroupCallToken(t, join.Token, s.cfg.LiveKit.APISecret)
	if grants.Name != "bob:remote.test" {
		t.Fatalf("token name = %q, want the user id fallback", grants.Name)
	}

	messages, _, _, err := s.store.GetMessagesPaginatedE(ctx, chat.ID, 10, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) == 0 || messages[0].FromNick != "bob:remote.test" {
		t.Fatalf("card = %+v, want the user id fallback", messages)
	}
}

func TestJoinFederatedGroupCallValidatesPeerAndChat(t *testing.T) {
	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	ctx := context.Background()
	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := s.JoinFederatedGroupCall(ctx, "other.test", "bob:remote.test", chat.ID, "Bob"); !errors.Is(err, ErrNotParticipant) {
		t.Fatalf("foreign peer = %v, want ErrNotParticipant", err)
	}
	if _, err := s.JoinFederatedGroupCall(ctx, "remote.test", "carol:remote.test", chat.ID, "Carol"); !errors.Is(err, ErrNotParticipant) {
		t.Fatalf("non-member = %v, want ErrNotParticipant", err)
	}
	if _, err := s.JoinFederatedGroupCall(ctx, "remote.test", "bob:remote.test", "missing", "Bob"); !errors.Is(err, ErrChatNotFound) {
		t.Fatalf("missing chat = %v, want ErrChatNotFound", err)
	}

	replica := &model.Chat{
		ID: "chat-replica", Type: chatTypeGroup,
		Members:      []string{"alice:remote.test", "bob:localhost:8080"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.store.CreateRemoteChat(ctx, replica); err != nil {
		t.Fatal(err)
	}
	if _, err := s.JoinFederatedGroupCall(ctx, "localhost:8080", "bob:localhost:8080", replica.ID, "Bob"); !errors.Is(err, ErrGroupCallNotGroup) {
		t.Fatalf("replica chat = %v, want ErrGroupCallNotGroup", err)
	}
}

func replicaJoinView(chatID string) GroupCallJoin {
	return GroupCallJoin{
		Call: GroupCallView{
			ID: "call-1", ChatID: chatID, Room: "chat:" + chatID,
			StartedBy: "bob:localhost:8080", StartedAt: time.Now().UTC(),
			Status: model.GroupCallStatusActive, ParticipantIDs: []string{"bob:localhost:8080"},
		},
		Token: "jwt", LiveKitURL: "wss://livekit.remote.test",
	}
}

func TestJoinGroupCallRejectsReplicaWithLocalBot(t *testing.T) {
	s := newTestService(t)
	fed := &fakeFed{}
	s.SetFederationClient(fed)
	ctx := context.Background()

	bot, err := s.store.CreateUser(ctx, "bot@test.local", "bot", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.store.DB().Model(&model.User{}).Where("id = ?", bot.ID).
		Update("is_bot", true).Error; err != nil {
		t.Fatal(err)
	}
	bob, err := s.store.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat := &model.Chat{
		ID: "chat-replica", Type: chatTypeGroup,
		Members:      []string{bot.ID, bob.ID},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}

	if _, err := s.JoinGroupCall(ctx, bob.ID, chat.ID); !errors.Is(err, ErrGroupCallBotMember) {
		t.Fatalf("error = %v, want ErrGroupCallBotMember", err)
	}
	if fed.requestCount() != 0 {
		t.Fatalf("federated requests = %d, want none", fed.requestCount())
	}
}

func TestJoinGroupCallFailsWhenReplicaCannotBeCached(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	ctx := context.Background()

	other := &model.Chat{
		ID: "chat-other", Type: chatTypeGroup,
		Members:      []string{"alice:remote.test", "bob:localhost:8080"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.store.CreateRemoteChat(ctx, other); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: other.ID, Room: liveKitRoom(other.ID),
		StartedBy: "alice:remote.test", StartedAt: time.Now().UTC(),
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	responseBody, err := json.Marshal(replicaJoinView(chatID))
	if err != nil {
		t.Fatal(err)
	}
	fed.responseBody = responseBody

	if _, err := s.JoinGroupCall(ctx, "bob:localhost:8080", chatID); !errors.Is(err, ErrGroupCallUnavailable) {
		t.Fatalf("error = %v, want ErrGroupCallUnavailable", err)
	}
	if _, ok := s.store.GetActiveGroupCall(ctx, chatID); ok {
		t.Fatal("a failed join cache left an active replica")
	}
}

func TestJoinGroupCallRejectsLocalNonMemberOfReplica(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	ctx := context.Background()
	carol, err := s.store.CreateUser(ctx, "carol@test.local", "carol", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	responseBody, err := json.Marshal(replicaJoinView(chatID))
	if err != nil {
		t.Fatal(err)
	}
	fed.responseBody = responseBody

	if _, err := s.JoinGroupCall(ctx, carol.ID, chatID); !errors.Is(err, ErrNotParticipant) {
		t.Fatalf("error = %v, want ErrNotParticipant", err)
	}
	if fed.requestCount() != 0 {
		t.Fatalf("federated requests = %d, want 0", fed.requestCount())
	}
}

func TestJoinGroupCallRejectsForeignReplicaChatID(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	view := replicaJoinView(chatID)
	view.Call.ChatID = "other-chat"
	view.Call.Room = "chat:other-chat"
	responseBody, err := json.Marshal(view)
	if err != nil {
		t.Fatal(err)
	}
	fed.responseBody = responseBody

	if _, err := s.JoinGroupCall(context.Background(), "bob:localhost:8080", chatID); !errors.Is(err, ErrGroupCallUnavailable) {
		t.Fatalf("error = %v, want ErrGroupCallUnavailable", err)
	}
	if _, ok := s.store.GetActiveGroupCall(context.Background(), chatID); ok {
		t.Fatal("a view for another chat must not be cached")
	}
}

func TestJoinGroupCallNormalizesReplicaRoom(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	view := replicaJoinView(chatID)
	view.Call.Room = "chat:foreign"
	responseBody, err := json.Marshal(view)
	if err != nil {
		t.Fatal(err)
	}
	fed.responseBody = responseBody

	join, err := s.JoinGroupCall(context.Background(), "bob:localhost:8080", chatID)
	if err != nil {
		t.Fatal(err)
	}
	if join.Call.Room != liveKitRoom(chatID) {
		t.Fatalf("returned room = %q, want %q", join.Call.Room, liveKitRoom(chatID))
	}
	replica, ok := s.store.GetActiveGroupCall(context.Background(), chatID)
	if !ok {
		t.Fatal("the join response was not cached as a replica")
	}
	if replica.ChatID != chatID || replica.Room != liveKitRoom(chatID) {
		t.Fatalf("replica = %+v", replica)
	}
}

func TestJoinGroupCallRejectsEndedReplicaView(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	view := replicaJoinView(chatID)
	view.Call.Status = model.GroupCallStatusEnded
	responseBody, err := json.Marshal(view)
	if err != nil {
		t.Fatal(err)
	}
	fed.responseBody = responseBody

	if _, err := s.JoinGroupCall(context.Background(), "bob:localhost:8080", chatID); !errors.Is(err, ErrGroupCallUnavailable) {
		t.Fatalf("error = %v, want ErrGroupCallUnavailable", err)
	}
	if _, ok := s.store.GetGroupCall(context.Background(), view.Call.ID); ok {
		t.Fatal("an ended owner view must not be cached")
	}
}

func TestJoinGroupCallProxiesReplicaToOwner(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	responseBody, err := json.Marshal(GroupCallJoin{
		Call: GroupCallView{
			ID: "call-1", ChatID: chatID, Room: "chat:" + chatID,
			StartedBy: "bob:localhost:8080", StartedAt: time.Now().UTC(),
			Status: model.GroupCallStatusActive, ParticipantIDs: []string{"bob:localhost:8080"},
		},
		Token: "jwt", LiveKitURL: "wss://livekit.remote.test",
	})
	if err != nil {
		t.Fatal(err)
	}
	fed.responseBody = responseBody

	join, err := s.JoinGroupCall(context.Background(), "bob:localhost:8080", chatID)
	if err != nil {
		t.Fatal(err)
	}
	if join.Token != "jwt" {
		t.Fatalf("token = %q", join.Token)
	}
	method, urlStr, body := fed.lastRequest()
	if method != http.MethodPost || urlStr != "https://remote.test/api/federated/groups/"+chatID+"/call/join" {
		t.Fatalf("request = %s %s", method, urlStr)
	}
	payload := body.(map[string]any)
	if payload["userId"] != "bob:localhost:8080" || payload["displayName"] != "bob" {
		t.Fatalf("body = %+v", payload)
	}
	replica, ok := s.store.GetActiveGroupCall(context.Background(), chatID)
	if !ok {
		t.Fatal("the join response was not cached as a replica")
	}
	if replica.OwnerServer != "remote.test" || replica.Status != model.GroupCallStatusActive {
		t.Fatalf("replica = %+v", replica)
	}

	// A rejoin must refresh the token instead of tripping the generic busy
	// check on the replica the first join just cached.
	if _, err := s.JoinGroupCall(context.Background(), "bob:localhost:8080", chatID); err != nil {
		t.Fatalf("rejoin = %v", err)
	}
}

func TestJoinGroupCallMapsFederationErrors(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	ctx := context.Background()

	fed.err = &federation.StatusError{Status: http.StatusConflict, Body: `{"code":"group-call-full"}`}
	if _, err := s.JoinGroupCall(ctx, "bob:localhost:8080", chatID); !errors.Is(err, ErrGroupCallFull) {
		t.Fatalf("error = %v, want ErrGroupCallFull", err)
	}

	// A missing chat is not a missing key version: join must report the
	// federation problem instead of steering the client to the key store.
	fed.err = &federation.StatusError{Status: http.StatusNotFound, Body: `{"error":"chat not found"}`}
	if _, err := s.JoinGroupCall(ctx, "bob:localhost:8080", chatID); !errors.Is(err, ErrGroupCallUnavailable) {
		t.Fatalf("404 error = %v, want ErrGroupCallUnavailable", err)
	} else if errors.Is(err, ErrGroupCallKeyNotFound) {
		t.Fatal("a missing chat was reported as a missing key")
	}
}

func TestMapFederatedGroupCallError(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want error
	}{
		{"full", &federation.StatusError{Status: http.StatusConflict, Body: `{"code":"group-call-full"}`}, ErrGroupCallFull},
		{"ended", &federation.StatusError{Status: http.StatusConflict, Body: `{"code":"group-call-ended"}`}, ErrGroupCallEnded},
		{"not group", &federation.StatusError{Status: http.StatusBadRequest, Body: `{"code":"group-call-not-group"}`}, ErrGroupCallNotGroup},
		{"unavailable", &federation.StatusError{Status: http.StatusServiceUnavailable, Body: `{"code":"group-call-unavailable"}`}, ErrGroupCallUnavailable},
		{"bot", &federation.StatusError{Status: http.StatusForbidden, Body: `{"code":"group-call-has-bot"}`}, ErrGroupCallBotMember},
		{"not federated", &federation.StatusError{Status: http.StatusServiceUnavailable, Body: `{"code":"group-call-not-federated"}`}, ErrGroupCallNotFederated},
		{"busy", &federation.StatusError{Status: http.StatusConflict, Body: `{"code":"busy-caller"}`}, calls.ErrBusyCaller},
		{"not participant", &federation.StatusError{Status: http.StatusForbidden, Body: `{"code":"not-participant"}`}, ErrNotParticipant},
		{"key not found code", &federation.StatusError{Status: http.StatusNotFound, Body: `{"code":"group-call-key-not-found"}`}, ErrGroupCallKeyNotFound},
		{"chat not found code", &federation.StatusError{Status: http.StatusNotFound, Body: `{"code":"chat-not-found"}`}, ErrGroupCallUnavailable},
		{"chat not found 404", &federation.StatusError{Status: http.StatusNotFound, Body: `{"error":"chat not found"}`}, ErrGroupCallUnavailable},
		{"key stale", &federation.StatusError{Status: http.StatusConflict, Body: `{"code":"group-call-key-stale"}`}, ErrGroupCallKeyStale},
		{"no protocol", fmt.Errorf("protocol: %w", federation.ErrNoCommonProtocol), ErrGroupCallNotFederated},
		{"unknown", errFederatedTestBoom, ErrGroupCallUnavailable},
	}

	for _, c := range cases {
		if got := mapFederatedGroupCallError(c.err); !errors.Is(got, c.want) {
			t.Errorf("%s: mapFederatedGroupCallError(%v) = %v, want %v", c.name, c.err, got, c.want)
		}
		if errors.Is(mapFederatedGroupCallError(c.err), ErrGroupCallKeyNotFound) && !errors.Is(c.want, ErrGroupCallKeyNotFound) {
			t.Errorf("%s: join/read error was misread as a missing key", c.name)
		}
	}
}

func TestMapFederatedGroupCallKeyErrorKeepsKeyNotFound(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want error
	}{
		{"uncoded 404", &federation.StatusError{Status: http.StatusNotFound}, ErrGroupCallKeyNotFound},
		{"key not found code", &federation.StatusError{Status: http.StatusNotFound, Body: `{"code":"group-call-key-not-found"}`}, ErrGroupCallKeyNotFound},
		{"chat not found code", &federation.StatusError{Status: http.StatusNotFound, Body: `{"code":"chat-not-found"}`}, ErrGroupCallUnavailable},
		{"key stale", &federation.StatusError{Status: http.StatusConflict, Body: `{"code":"group-call-key-stale"}`}, ErrGroupCallKeyStale},
	}

	for _, c := range cases {
		if got := mapFederatedGroupCallKeyError(c.err); !errors.Is(got, c.want) {
			t.Errorf("%s: mapFederatedGroupCallKeyError(%v) = %v, want %v", c.name, c.err, got, c.want)
		}
	}
}

func TestGroupCallForChatProxiesReplica(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	body, err := json.Marshal(struct {
		Call *GroupCallView `json:"call"`
	}{Call: &GroupCallView{
		ID: "call-1", ChatID: chatID, Room: "chat:foreign",
		StartedBy: "alice:remote.test", StartedAt: time.Now().UTC(),
		Status: model.GroupCallStatusActive, ParticipantIDs: []string{"alice:remote.test"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	fed.responseBody = body

	view, found, err := s.GroupCallForChat(context.Background(), "bob:localhost:8080", chatID)
	if err != nil {
		t.Fatal(err)
	}
	if !found || view == nil || view.ID != "call-1" {
		t.Fatalf("view = %+v, found = %v", view, found)
	}
	if view.Room != liveKitRoom(chatID) {
		t.Fatalf("view room = %q, want %q", view.Room, liveKitRoom(chatID))
	}
	if method, urlStr, _ := fed.lastRequest(); method != http.MethodGet ||
		urlStr != "https://remote.test/api/federated/groups/"+chatID+"/call?userId=bob%3Alocalhost%3A8080" {

		t.Fatalf("request = %s %s", method, urlStr)
	}
	if replica, ok := s.store.GetActiveGroupCall(context.Background(), chatID); !ok || replica.ID != "call-1" {
		t.Fatalf("replica = %+v, ok = %v", replica, ok)
	}

	// The read inserted a replica the server did not have: other local
	// clients must learn about the call without waiting for catch-up.
	var updated bool
	for _, event := range recorder.all() {
		if event.UserID == "bob:localhost:8080" && event.Event.Event == eventGroupCallUpdated {
			updated = true
		}
	}
	if !updated {
		t.Fatal("group_call_updated was not broadcast after the lazy read")
	}
}

func TestGroupCallForChatAcceptsOwnerViewWithStaleRoster(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	ctx := context.Background()
	body, err := json.Marshal(struct {
		Call *GroupCallView `json:"call"`
	}{Call: &GroupCallView{
		ID: "call-1", ChatID: chatID, Room: liveKitRoom(chatID),
		StartedBy: "carol:remote.test", StartedAt: time.Now().UTC(),
		Status: model.GroupCallStatusActive, ParticipantIDs: []string{"carol:remote.test"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	fed.responseBody = body

	// The owner is authoritative for membership: the local roster can lag
	// behind and must not reject a valid live call.
	view, found, err := s.GroupCallForChat(ctx, "bob:localhost:8080", chatID)
	if err != nil {
		t.Fatal(err)
	}
	if !found || view == nil || view.ID != "call-1" {
		t.Fatalf("view = %+v, found = %v", view, found)
	}
	if view.ChatID != chatID || view.Room != liveKitRoom(chatID) {
		t.Fatalf("normalized view = %+v", view)
	}
}

func TestGroupCallForChatRejectsForeignReplicaChatID(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	body, err := json.Marshal(struct {
		Call *GroupCallView `json:"call"`
	}{Call: &GroupCallView{
		ID: "call-1", ChatID: "other-chat", Room: "chat:other-chat",
		StartedBy: "alice:remote.test", StartedAt: time.Now().UTC(),
		Status: model.GroupCallStatusActive, ParticipantIDs: []string{"alice:remote.test"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	fed.responseBody = body

	view, found, err := s.GroupCallForChat(context.Background(), "bob:localhost:8080", chatID)
	if err != nil {
		t.Fatal(err)
	}
	if found || view != nil {
		t.Fatalf("view = %+v, found = %v", view, found)
	}
	if _, ok := s.store.GetActiveGroupCall(context.Background(), chatID); ok {
		t.Fatal("a view for another chat must not be cached")
	}
}

func TestGroupCallForChatIgnoresMissingFederatedCall(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	fed.responseBody = []byte(`{"call":null}`)

	view, found, err := s.GroupCallForChat(context.Background(), "bob:localhost:8080", chatID)
	if err != nil {
		t.Fatal(err)
	}
	if found || view != nil {
		t.Fatalf("view = %+v, found = %v", view, found)
	}
	if _, ok := s.store.GetActiveGroupCall(context.Background(), chatID); ok {
		t.Fatal("a missing remote call must not be cached")
	}
}

func TestOwnerJoinFederatesStartedEvent(t *testing.T) {
	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	s.SetLiveKitAdmin(&fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}})
	fed := &postRecordingFed{}
	s.SetFederationClient(fed)

	ctx := context.Background()
	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := s.JoinFederatedGroupCall(ctx, "remote.test", "bob:remote.test", chat.ID, "Bob"); err != nil {
		t.Fatal(err)
	}

	posts, requests := fed.counts()
	if posts != 1 || requests != 0 {
		t.Fatalf("posts = %d, requests = %d, want one durable event and no direct request", posts, requests)
	}
	post := fed.lastPost()
	if post.method != http.MethodPost || post.remoteServer != "remote.test" ||
		post.path != "/api/federated/groups/"+chat.ID+"/call/events" {

		t.Fatalf("post = %+v", post)
	}
	payload := post.body.(map[string]any)
	if payload["type"] != "started" || payload["startedByName"] != "Bob" {
		t.Fatalf("payload = %+v", payload)
	}
	card, ok := payload["card"].(*model.Message)
	if !ok || card.ID == "" || card.CallID == "" || card.ChatID != chat.ID {
		t.Fatalf("started payload card = %#v", payload["card"])
	}
}

func TestBroadcastEndedFederatesDurably(t *testing.T) {
	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	s.SetLiveKitAdmin(&fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}})
	ctx := context.Background()

	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.JoinGroupCall(ctx, alice.ID, chat.ID); err != nil {
		t.Fatal(err)
	}
	call, ok := s.store.GetActiveGroupCall(ctx, chat.ID)
	if !ok {
		t.Fatal("call is not active")
	}

	// Only the end event must be counted: the join happened before the fake
	// was attached.
	fed := &postRecordingFed{}
	s.SetFederationClient(fed)
	s.finishGroupCall(ctx, call, "empty")

	posts, requests := fed.counts()
	if posts != 1 || requests != 0 {
		t.Fatalf("posts = %d, requests = %d, want one durable ended event", posts, requests)
	}
	post := fed.lastPost()
	if post.method != http.MethodPost || post.remoteServer != "remote.test" ||
		post.path != "/api/federated/groups/"+chat.ID+"/call/events" {

		t.Fatalf("post = %+v", post)
	}
	payload := post.body.(map[string]any)
	if payload["type"] != "ended" {
		t.Fatalf("payload = %+v", payload)
	}
}

func TestBroadcastUpdatedFederatesEphemeralEvent(t *testing.T) {
	s := newTestService(t)
	fed := &postRecordingFed{}
	s.SetFederationClient(fed)
	ctx := context.Background()

	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	// Chat creation may itself talk to the peer; count only the broadcast.
	fed = &postRecordingFed{}
	s.SetFederationClient(fed)

	started := time.Now().UTC()
	s.broadcastGroupCall(ctx, chat.ID, eventGroupCallUpdated, GroupCallView{
		ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: alice.ID, StartedAt: started,
		Status: model.GroupCallStatusActive,
	})

	deadline := time.Now().Add(time.Second)
	for fed.requestCount() == 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}

	posts, requests := fed.counts()
	if posts != 0 || requests != 1 {
		t.Fatalf("posts = %d, requests = %d, want only an ephemeral request", posts, requests)
	}
	request := fed.lastRequest()
	if request.method != http.MethodPost || request.path != "https://remote.test/api/federated/groups/"+chat.ID+"/call/events" {
		t.Fatalf("request = %+v", request)
	}
	payload := request.body.(map[string]any)
	if payload["type"] != "updated" {
		t.Fatalf("payload = %+v", payload)
	}
}

func TestBroadcastGroupCallFederatesPointerView(t *testing.T) {
	s := newTestService(t)
	fed := &postRecordingFed{}
	s.SetFederationClient(fed)
	ctx := context.Background()

	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	fed = &postRecordingFed{}
	s.SetFederationClient(fed)

	view := GroupCallView{
		ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: alice.ID, StartedAt: time.Now().UTC(),
		Status: model.GroupCallStatusActive,
	}
	s.broadcastGroupCall(ctx, chat.ID, eventGroupCallUpdated, &view)

	deadline := time.Now().Add(time.Second)
	for fed.requestCount() == 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}

	if posts, requests := fed.counts(); posts != 0 || requests != 1 {
		t.Fatalf("posts = %d, requests = %d, want one ephemeral request", posts, requests)
	}
	request := fed.lastRequest()
	if request.method != http.MethodPost ||
		request.path != "https://remote.test/api/federated/groups/"+chat.ID+"/call/events" {

		t.Fatalf("request = %+v", request)
	}
	if payload := request.body.(map[string]any); payload["type"] != "updated" {
		t.Fatalf("payload = %+v", payload)
	}
}

func TestApplyFederatedStartedEventStoresCardAndNotifies(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	push := &mockPushService{sent: make(chan []byte, 2)}
	s.push = push
	ctx := context.Background()
	started := time.Now().UTC().Add(-10 * time.Second)

	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.store.AddPushSubscriptionForSession(
		ctx, alice.ID, "", "https://fcm.googleapis.com/fcm/send/xyz", "dGVzdA==", "aHVl"); err != nil {
		t.Fatal(err)
	}

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{alice.ID, "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	card := &model.Message{
		ID: "card-1", ChatID: chat.ID, FromID: "bob:remote.test", FromNick: "Bob",
		Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
	}
	event := &FederatedGroupCallEvent{
		Type: "started",
		Call: GroupCallView{
			ID: "call-1", ChatID: chat.ID, Room: "chat:" + chat.ID,
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive, PeakParticipants: 1,
			ParticipantIDs: []string{"bob:remote.test"},
			RekeyBy:        "bob:remote.test",
		},
		Card: card, StartedByName: "Bob",
	}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", event); err != nil {
		t.Fatal(err)
	}
	// The retry carries a stale snapshot; it must not overwrite the stored one.
	retry := *event
	retry.Call.ParticipantIDs = []string{"bob:remote.test", alice.ID}
	retry.Call.PeakParticipants = 9
	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &retry); err != nil {
		t.Fatal(err)
	}

	if _, err := s.store.GetMessage(ctx, chat.ID, "card-1"); err != nil {
		t.Fatalf("card missing: %v", err)
	}
	call, ok := s.store.GetGroupCall(ctx, "call-1")
	if !ok || call.PeakParticipants != 1 || !slices.Equal(call.ParticipantIDs, []string{"bob:remote.test"}) ||
		call.RekeyBy != "bob:remote.test" {

		t.Fatalf("a repeated start overwrote the snapshot: %+v", call)
	}
	var cards int64
	if err := s.store.DB().Model(&model.Message{}).
		Where("chat_id = ? AND call_id = ? AND kind = ?", chat.ID, "call-1", model.MessageKindGroupCall).
		Count(&cards).Error; err != nil {
		t.Fatal(err)
	}
	if cards != 1 {
		t.Fatalf("stored cards = %d, want one", cards)
	}

	assertFederatedStartedNotifications(t, recorder, chat.Members, "Bob", "card-1", "bob:remote.test")

	select {
	case <-push.sent:
	case <-time.After(time.Second):
		t.Fatal("no push for the offline member")
	}
	select {
	case <-push.sent:
		t.Fatal("a repeated start pushed twice")
	case <-time.After(100 * time.Millisecond):
	}
}

func TestApplyFederatedStartedAnnouncesJoinCachedCall(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	ctx := context.Background()
	started := time.Now().UTC().Add(-10 * time.Second)

	view := GroupCallView{
		ID: "call-1", ChatID: chatID, Room: liveKitRoom(chatID),
		StartedBy: "alice:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, ParticipantIDs: []string{"alice:remote.test"},
		RekeyBy: "alice:remote.test",
	}
	response, err := json.Marshal(GroupCallJoin{
		Call: view, Token: "jwt", LiveKitURL: "wss://livekit.remote.test",
	})
	if err != nil {
		t.Fatal(err)
	}
	fed.responseBody = response
	if _, err := s.JoinGroupCall(ctx, "bob:localhost:8080", chatID); err != nil {
		t.Fatal(err)
	}
	if cached, ok := s.store.GetActiveGroupCall(ctx, chatID); !ok || cached.StartAnnounced {
		t.Fatalf("join cache = %+v, want an unannounced replica", cached)
	}
	if _, err := s.store.AddPushSubscriptionForSession(
		ctx, "bob:localhost:8080", "", "https://fcm.googleapis.com/fcm/send/xyz", "dGVzdA==", "aHVl"); err != nil {
		t.Fatal(err)
	}

	recorder := &eventRecorder{}
	s.events = recorder
	push := &mockPushService{sent: make(chan []byte, 2)}
	s.push = push

	card := &model.Message{
		ID: "card-1", ChatID: chatID, FromID: "alice:remote.test", FromNick: "Alice",
		Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
	}
	event := &FederatedGroupCallEvent{
		Type: "started", Call: view, Card: card, StartedByName: "Alice",
	}
	for range 2 {
		if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", event); err != nil {
			t.Fatal(err)
		}
	}

	stored, ok := s.store.GetGroupCall(ctx, "call-1")
	if !ok || !stored.StartAnnounced {
		t.Fatalf("stored call = %+v, want start announced", stored)
	}
	assertFederatedStartedNotifications(t, recorder, []string{"alice:remote.test", "bob:localhost:8080"}, "Alice", "card-1", "alice:remote.test")

	select {
	case <-push.sent:
	case <-time.After(time.Second):
		t.Fatal("no push for the pre-created replica call")
	}
	select {
	case <-push.sent:
		t.Fatal("a duplicate started pushed twice")
	case <-time.After(100 * time.Millisecond):
	}
}

func TestApplyFederatedStartedAnnouncesCatchupRow(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC().Add(-10 * time.Second)
	members := []string{"alice:localhost:8080", "bob:remote.test"}

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup, Members: members,
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	view := GroupCallView{
		ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, ParticipantIDs: []string{"bob:remote.test"},
		RekeyBy: "bob:remote.test",
	}
	if !s.applyFederatedChatGroupCall(ctx, "remote.test", chat, &view) {
		t.Fatal("catch-up row was not applied")
	}
	recorder.events = nil

	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "started", Call: view,
		Card: &model.Message{
			ID: "card-1", ChatID: chat.ID, FromID: "bob:remote.test", FromNick: "Bob",
			Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
		},
	}); err != nil {
		t.Fatal(err)
	}

	assertFederatedStartedNotifications(t, recorder, members, "Bob", "card-1", "bob:remote.test")
}

func TestApplyFederatedStartedEndedCallDoesNotAnnounce(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Minute)
	endedAt := time.Now().UTC()

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: started, EndedAt: &endedAt,
		Status: model.GroupCallStatusEnded, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "started",
		Call: GroupCallView{
			ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive,
		},
		Card: &model.Message{
			ID: "card-1", ChatID: chat.ID, FromID: "bob:remote.test", FromNick: "Bob",
			Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
		},
	}); err != nil {
		t.Fatal(err)
	}

	stored, ok := s.store.GetGroupCall(ctx, "call-1")
	if !ok || stored.Status != model.GroupCallStatusEnded || stored.StartAnnounced {
		t.Fatalf("stored call = %+v, want an ended unannounced call", stored)
	}
	if events := recorder.all(); len(events) != 0 {
		t.Fatalf("events = %+v, want none", events)
	}
	if _, err := s.store.GetMessage(ctx, chat.ID, "card-1"); err == nil {
		t.Fatal("an ended call created a card")
	}
}

func assertFederatedStartedNotifications(t *testing.T, recorder *eventRecorder, members []string, starterName, cardID, rekeyBy string) {
	t.Helper()

	var newMessages, startedEvents int
	for _, recorded := range recorder.all() {
		switch recorded.Event.Event {
		case eventNewMessage:
			newMessages++
			message, ok := recorded.Event.Data.(*model.Message)
			if !ok || message.ID != cardID || message.CallID == "" ||
				message.GroupCall == nil || message.GroupCall.ID != message.CallID {

				t.Fatalf("new_message payload = %#v", recorded.Event.Data)
			}
		case eventGroupCallStarted:
			startedEvents++
			payload, ok := recorded.Event.Data.(groupCallStartedEvent)
			if !ok || payload.StartedByName != starterName || payload.CardMessageID != cardID ||
				payload.Call.RekeyBy != rekeyBy {

				t.Fatalf("started payload = %#v", recorded.Event.Data)
			}
		}
	}
	if newMessages != len(members) {
		t.Fatalf("new_message events = %d, want one per member despite the retry", newMessages)
	}
	if startedEvents != len(members) {
		t.Fatalf("group_call_started events = %d, want one per member despite the retry", startedEvents)
	}
}

func TestApplyFederatedStaleStartedUsesUpdated(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	push := &mockPushService{sent: make(chan []byte, 1)}
	s.push = push
	ctx := context.Background()
	started := time.Now().UTC().Add(-10 * time.Minute)

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if _, err := s.store.AddPushSubscriptionForSession(
		ctx, "alice:localhost:8080", "", "https://fcm.googleapis.com/fcm/send/xyz", "dGVzdA==", "aHVl"); err != nil {
		t.Fatal(err)
	}
	card := &model.Message{
		ID: "card-1", ChatID: chat.ID, FromID: "bob:remote.test", FromNick: "Bob",
		Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
	}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "started",
		Call: GroupCallView{
			ID: "call-1", ChatID: chat.ID, Room: "chat:" + chat.ID,
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive, ParticipantIDs: []string{"bob:remote.test"},
		},
		Card: card, StartedByName: "Bob",
	}); err != nil {
		t.Fatal(err)
	}

	var updated int
	for _, event := range recorder.all() {
		switch event.Event.Event {
		case eventGroupCallStarted:
			t.Fatal("a stale start must not produce group_call_started")
		case eventGroupCallUpdated:
			updated++
			view, ok := event.Event.Data.(GroupCallView)
			if !ok || view.ID != "call-1" {
				t.Fatalf("updated payload = %#v", event.Event.Data)
			}
		}
	}
	if updated != len(chat.Members) {
		t.Fatalf("updated events = %d, want one per member", updated)
	}
	select {
	case <-push.sent:
		t.Fatal("a stale start pushed an offline member")
	case <-time.After(100 * time.Millisecond):
	}
}

func TestApplyFederatedEndedEventIsIdempotent(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Minute)
	endedAt := time.Now().UTC()

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	event := &FederatedGroupCallEvent{
		Type: "ended",
		Call: GroupCallView{
			ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
			StartedBy: "bob:remote.test", StartedAt: started,
			EndedAt: &endedAt, Status: model.GroupCallStatusEnded, EndReason: "empty",
		},
	}
	for range 2 {
		if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", event); err != nil {
			t.Fatal(err)
		}
	}

	call, ok := s.store.GetGroupCall(ctx, "call-1")
	if !ok || call.Status != model.GroupCallStatusEnded || call.EndReason != "empty" {
		t.Fatalf("call = %+v", call)
	}
	var ended int
	for _, event := range recorder.all() {
		if event.Event.Event == eventGroupCallEnded {
			ended++
		}
	}
	if ended != 2 {
		t.Fatalf("ended events = %d, want one per member", ended)
	}
}

func TestApplyFederatedEndedRetriesStoreFailure(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Minute)
	endedAt := time.Now().UTC()

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.store.DB().Exec(`
		CREATE TRIGGER fail_group_call_end
		BEFORE UPDATE ON group_calls
		WHEN NEW.status = 'ended'
		BEGIN SELECT RAISE(ABORT, 'transient'); END`).Error; err != nil {
		t.Fatal(err)
	}

	event := &FederatedGroupCallEvent{
		Type: "ended",
		Call: GroupCallView{
			ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
			StartedBy: "bob:remote.test", StartedAt: started,
			EndedAt: &endedAt, Status: model.GroupCallStatusEnded, EndReason: "empty",
		},
	}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", event); err == nil {
		t.Fatal("a transient store failure must be returned for a retry")
	}
	if call, ok := s.store.GetGroupCall(ctx, "call-1"); !ok || call.Status != model.GroupCallStatusActive {
		t.Fatalf("call = %+v, want it still active after the failed end", call)
	}

	if err := s.store.DB().Exec("DROP TRIGGER fail_group_call_end").Error; err != nil {
		t.Fatal(err)
	}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", event); err != nil {
		t.Fatalf("retry after the transient failure: %v", err)
	}
	if call, ok := s.store.GetGroupCall(ctx, "call-1"); !ok || call.Status != model.GroupCallStatusEnded {
		t.Fatalf("call = %+v, want it ended after the retry", call)
	}
}

func TestApplyFederatedUpdatedIgnoresEndedReplica(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	ended := time.Now().UTC()

	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: ended.Add(-time.Minute),
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: "bob:remote.test", StartedAt: ended.Add(-time.Minute),
		EndedAt: &ended, Status: model.GroupCallStatusEnded, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "updated",
		Call: GroupCallView{
			ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
			StartedBy: "bob:remote.test", StartedAt: ended.Add(-time.Minute),
			Status: model.GroupCallStatusActive,
		},
	}); err != nil {
		t.Fatal(err)
	}

	call, ok := s.store.GetGroupCall(ctx, "call-1")
	if !ok || call.Status != model.GroupCallStatusEnded {
		t.Fatalf("call = %+v", call)
	}
}

func TestApplyFederatedUpdatedBroadcastsToMembers(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Minute)

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	participants := []string{"bob:remote.test", "alice:localhost:8080"}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "updated",
		Call: GroupCallView{
			ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive, ParticipantIDs: participants,
			RekeyBy: "bob:remote.test",
		},
	}); err != nil {
		t.Fatal(err)
	}

	stored, ok := s.store.GetGroupCall(ctx, "call-1")
	if !ok || !slices.Equal(stored.ParticipantIDs, participants) || stored.RekeyBy != "bob:remote.test" {
		t.Fatalf("stored participants = %+v", stored)
	}

	var updated int
	for _, recorded := range recorder.all() {
		if recorded.Event.Event != eventGroupCallUpdated {
			continue
		}
		updated++
		view, ok := recorded.Event.Data.(GroupCallView)
		if !ok || view.ID != "call-1" || !slices.Equal(view.ParticipantIDs, participants) ||
			view.RekeyBy != "bob:remote.test" {

			t.Fatalf("updated payload = %#v", recorded.Event.Data)
		}
	}
	if updated != len(chat.Members) {
		t.Fatalf("updated events = %d, want one per member", updated)
	}
}

func TestApplyFederatedEventRejectsCallFromAnotherChat(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Minute)

	chatA := &model.Chat{
		ID: "chat-a", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	chatB := &model.Chat{
		ID: "chat-b", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chatA); err != nil {
		t.Fatal(err)
	}
	if err := s.store.CreateRemoteChat(ctx, chatB); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "shared-call", ChatID: chatB.ID, Room: liveKitRoom(chatB.ID),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	endedAt := time.Now().UTC()
	for _, event := range []*FederatedGroupCallEvent{
		{
			Type: "updated",
			Call: GroupCallView{
				ID: "shared-call", ChatID: chatA.ID, Room: liveKitRoom(chatA.ID),
				StartedBy: "bob:remote.test", StartedAt: started,
				Status: model.GroupCallStatusActive,
			},
		},
		{
			Type: "ended",
			Call: GroupCallView{
				ID: "shared-call", ChatID: chatA.ID, Room: liveKitRoom(chatA.ID),
				StartedBy: "bob:remote.test", StartedAt: started,
				EndedAt: &endedAt, Status: model.GroupCallStatusEnded, EndReason: "empty",
			},
		},
	} {
		if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", event); err != nil {
			t.Fatalf("%s: %v", event.Type, err)
		}
	}

	call, ok := s.store.GetGroupCall(ctx, "shared-call")
	if !ok || call.ChatID != chatB.ID || call.Status != model.GroupCallStatusActive {
		t.Fatalf("foreign call was changed: %+v", call)
	}
	if len(recorder.all()) != 0 {
		t.Fatalf("events = %+v, want none for a foreign call", recorder.all())
	}
}

func TestApplyFederatedStartedSkipsForeignCall(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Second)

	chatA := &model.Chat{
		ID: "chat-a", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	chatB := &model.Chat{
		ID: "chat-b", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chatA); err != nil {
		t.Fatal(err)
	}
	if err := s.store.CreateRemoteChat(ctx, chatB); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chatB.ID, Room: liveKitRoom(chatB.ID),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "started",
		Call: GroupCallView{
			ID: "call-1", ChatID: chatA.ID, Room: liveKitRoom(chatA.ID),
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive,
		},
		Card: &model.Message{
			ID: "card-a", ChatID: chatA.ID, FromID: "bob:remote.test", FromNick: "Bob",
			Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
		},
	}); err != nil {
		t.Fatalf("foreign call must be a permanent skip: %v", err)
	}

	call, ok := s.store.GetGroupCall(ctx, "call-1")
	if !ok || call.ChatID != chatB.ID {
		t.Fatalf("call = %+v", call)
	}
	if _, err := s.store.GetMessage(ctx, chatA.ID, "card-a"); err == nil {
		t.Fatal("card was inserted despite the id conflict")
	}
	if len(recorder.all()) != 0 {
		t.Fatalf("events = %+v, want none", recorder.all())
	}
}

func TestApplyFederatedStartedSkipsCardIDConflict(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()

	chat := &model.Chat{
		ID: "chat-a", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	other := &model.Chat{
		ID: "chat-b", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.store.CreateRemoteChat(ctx, other); err != nil {
		t.Fatal(err)
	}
	if err := s.store.DB().Create(&model.Message{
		ID: "card-1", ChatID: other.ID, FromID: "bob:remote.test",
		Kind: model.MessageKindText, CreatedAt: started,
	}).Error; err != nil {
		t.Fatal(err)
	}

	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "started",
		Call: GroupCallView{
			ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive,
		},
		Card: &model.Message{
			ID: "card-1", ChatID: chat.ID, FromID: "bob:remote.test", FromNick: "Bob",
			Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
		},
	}); err != nil {
		t.Fatalf("card id conflict must be a permanent skip: %v", err)
	}

	if _, err := s.store.GetMessage(ctx, chat.ID, "card-1"); err == nil {
		t.Fatal("a conflicting card was inserted")
	}
	if len(recorder.all()) != 0 {
		t.Fatalf("events = %+v, want none", recorder.all())
	}
}

func TestApplyFederatedInvalidViewIsRejected(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name string
		view GroupCallView
	}{
		{"empty id", GroupCallView{
			ID: "", ChatID: "chat-1", Room: liveKitRoom("chat-1"),
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive,
		}},
		{"zero start", GroupCallView{
			ID: "call-1", ChatID: "chat-1", Room: liveKitRoom("chat-1"),
			StartedBy: "bob:remote.test", Status: model.GroupCallStatusActive,
		}},
		{"empty starter", GroupCallView{
			ID: "call-1", ChatID: "chat-1", Room: liveKitRoom("chat-1"),
			StartedAt: started, Status: model.GroupCallStatusActive,
		}},
		{"non-member starter", GroupCallView{
			ID: "call-1", ChatID: "chat-1", Room: liveKitRoom("chat-1"),
			StartedBy: "mallory:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive,
		}},
	}
	for _, c := range cases {
		if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
			Type: "updated", Call: c.view,
		}); !errors.Is(err, ErrInvalidGroupCallEvent) {
			t.Fatalf("%s: error = %v, want ErrInvalidGroupCallEvent", c.name, err)
		}
	}

	var stored int64
	if err := s.store.DB().Model(&model.GroupCall{}).Count(&stored).Error; err != nil {
		t.Fatal(err)
	}
	if stored != 0 {
		t.Fatalf("stored calls = %d, want none", stored)
	}
	if len(recorder.all()) != 0 {
		t.Fatalf("events = %+v, want none", recorder.all())
	}
}

// The event path validates the view before the store, so an invalid replica
// row is unreachable through it. The defensive skip still has to hold for the
// other callers of the store method.
func TestUpsertFederatedEventCallSkipsInvalidReplica(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	stored, err := s.upsertFederatedEventCall(ctx, &model.GroupCall{
		ID: "", ChatID: "chat-1", OwnerServer: "remote.test",
		Status: model.GroupCallStatusActive,
	})
	if err != nil || stored {
		t.Fatalf("stored = %v, error = %v, want a permanent skip", stored, err)
	}
}

func TestUpsertFederatedEventCallSkipsIDConflict(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-b", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-b", Room: liveKitRoom("chat-b"),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	stored, err := s.upsertFederatedEventCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-a", Room: liveKitRoom("chat-a"),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	})
	if err != nil || stored {
		t.Fatalf("stored = %v, error = %v, want a permanent skip", stored, err)
	}
}

func TestApplyFederatedGroupCallEventValidatesInput(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}

	view := GroupCallView{
		ID: "call-1", ChatID: "chat-1", Room: liveKitRoom("chat-1"),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive,
	}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "", &FederatedGroupCallEvent{
		Type: "updated", Call: view,
	}); !errors.Is(err, ErrNotParticipant) {
		t.Fatalf("empty peer = %v, want ErrNotParticipant", err)
	}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "other.test", &FederatedGroupCallEvent{
		Type: "updated", Call: view,
	}); !errors.Is(err, ErrNotParticipant) {
		t.Fatalf("foreign peer = %v, want ErrNotParticipant", err)
	}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "bogus", Call: view,
	}); !errors.Is(err, ErrInvalidGroupCallEvent) {
		t.Fatalf("unknown type = %v, want ErrInvalidGroupCallEvent", err)
	}

	baseCard := &model.Message{
		ID: "card-1", ChatID: "chat-1", FromID: "bob:remote.test", FromNick: "Bob",
		Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
	}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "started", Call: view,
	}); !errors.Is(err, ErrInvalidGroupCallEvent) {
		t.Fatalf("missing card = %v, want ErrInvalidGroupCallEvent", err)
	}

	cases := []struct {
		name   string
		mutate func(*model.Message)
	}{
		{"empty id", func(card *model.Message) { card.ID = "" }},
		{"foreign chat", func(card *model.Message) { card.ChatID = "other-chat" }},
		{"foreign call", func(card *model.Message) { card.CallID = "other-call" }},
		{"foreign starter", func(card *model.Message) { card.FromID = "alice:localhost:8080" }},
		{"wrong kind", func(card *model.Message) { card.Kind = model.MessageKindText }},
	}
	for _, c := range cases {
		card := *baseCard
		c.mutate(&card)
		if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
			Type: "started", Call: view, Card: &card,
		}); !errors.Is(err, ErrInvalidGroupCallEvent) {
			t.Fatalf("%s: error = %v, want ErrInvalidGroupCallEvent", c.name, err)
		}
	}

	if _, err := s.store.GetMessage(ctx, "chat-1", "card-1"); err == nil {
		t.Fatal("an invalid event stored a card")
	}
	if len(recorder.all()) != 0 {
		t.Fatalf("events = %+v, want none", recorder.all())
	}
}

func TestApplyFederatedStartedReplacesOlderCall(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	oldStarted := time.Now().UTC().Add(-time.Minute)
	newStarted := time.Now().UTC()

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: oldStarted,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "old-call", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: oldStarted,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "started",
		Call: GroupCallView{
			ID: "new-call", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
			StartedBy: "bob:remote.test", StartedAt: newStarted,
			Status: model.GroupCallStatusActive,
		},
		Card: &model.Message{
			ID: "new-card", ChatID: chat.ID, FromID: "bob:remote.test", FromNick: "Bob",
			Kind: model.MessageKindGroupCall, CallID: "new-call", CreatedAt: newStarted,
		},
	}); err != nil {
		t.Fatal(err)
	}

	oldCall, ok := s.store.GetGroupCall(ctx, "old-call")
	if !ok || oldCall.Status != model.GroupCallStatusEnded || oldCall.EndReason != "replaced" {
		t.Fatalf("old call = %+v", oldCall)
	}

	var endedOld, startedNew bool
	endedBeforeStarted := false
	for _, event := range recorder.all() {
		switch event.Event.Event {
		case eventGroupCallEnded:
			view, ok := event.Event.Data.(GroupCallView)
			if ok && view.ID == "old-call" {
				endedOld = true
				endedBeforeStarted = !startedNew
			}
		case eventGroupCallStarted:
			payload, ok := event.Event.Data.(groupCallStartedEvent)
			if ok && payload.Call.ID == "new-call" {
				startedNew = true
			}
		}
	}
	if !endedOld || !startedNew {
		t.Fatalf("events = %+v, want ended old then started new", recorder.all())
	}
	if !endedBeforeStarted {
		t.Fatal("group_call_started was sent before group_call_ended")
	}
}

func TestApplyFederatedStaleStartIsSkipped(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	newer := time.Now().UTC()
	older := newer.Add(-10 * time.Minute)

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: older,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "new-call", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: newer,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "started",
		Call: GroupCallView{
			ID: "old-call", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
			StartedBy: "bob:remote.test", StartedAt: older,
			Status: model.GroupCallStatusActive,
		},
		Card: &model.Message{
			ID: "old-card", ChatID: chat.ID, FromID: "bob:remote.test", FromNick: "Bob",
			Kind: model.MessageKindGroupCall, CallID: "old-call", CreatedAt: older,
		},
	}); err != nil {
		t.Fatalf("stale start must be a permanent skip: %v", err)
	}

	if _, ok := s.store.GetGroupCall(ctx, "old-call"); ok {
		t.Fatal("a stale start stored its call")
	}
	if _, err := s.store.GetMessage(ctx, chat.ID, "old-card"); err == nil {
		t.Fatal("a stale start stored its card")
	}
	if len(recorder.all()) != 0 {
		t.Fatalf("events = %+v, want none", recorder.all())
	}
}

func TestApplyFederatedUpdatedReplacesOlderCall(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	oldStarted := time.Now().UTC().Add(-time.Minute)
	newStarted := time.Now().UTC()

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: oldStarted,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "old-call", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: oldStarted,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "updated",
		Call: GroupCallView{
			ID: "new-call", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
			StartedBy: "bob:remote.test", StartedAt: newStarted,
			Status: model.GroupCallStatusActive, RekeyBy: "bob:remote.test",
		},
	}); err != nil {
		t.Fatal(err)
	}

	oldCall, ok := s.store.GetGroupCall(ctx, "old-call")
	if !ok || oldCall.Status != model.GroupCallStatusEnded || oldCall.EndReason != "replaced" {
		t.Fatalf("old call = %+v", oldCall)
	}

	var endedOld, updatedNew bool
	endedBeforeUpdated := false
	for _, event := range recorder.all() {
		switch event.Event.Event {
		case eventGroupCallEnded:
			view, ok := event.Event.Data.(GroupCallView)
			if ok && view.ID == "old-call" {
				endedOld = true
				endedBeforeUpdated = !updatedNew
			}
		case eventGroupCallUpdated:
			view, ok := event.Event.Data.(GroupCallView)
			if ok && view.ID == "new-call" {
				updatedNew = true
			}
		}
	}
	if !endedOld || !updatedNew {
		t.Fatalf("events = %+v, want ended old then updated new", recorder.all())
	}
	if !endedBeforeUpdated {
		t.Fatal("group_call_updated was sent before group_call_ended")
	}
}

func TestApplyFederatedStartedPushUsesCardNick(t *testing.T) {
	s := newFedTestService(t)
	push := &mockPushService{sent: make(chan []byte, 1)}
	s.push = push
	ctx := context.Background()
	started := time.Now().UTC().Add(-10 * time.Second)

	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.store.AddPushSubscriptionForSession(
		ctx, alice.ID, "", "https://fcm.googleapis.com/fcm/send/xyz", "dGVzdA==", "aHVl"); err != nil {
		t.Fatal(err)
	}

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{alice.ID, "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	card := &model.Message{
		ID: "card-1", ChatID: chat.ID, FromID: "bob:remote.test", FromNick: "Bob",
		Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
	}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "started",
		Call: GroupCallView{
			ID: "call-1", ChatID: chat.ID, Room: "chat:" + chat.ID,
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive, ParticipantIDs: []string{"bob:remote.test"},
		},
		Card: card, StartedByName: "Bob",
	}); err != nil {
		t.Fatal(err)
	}

	select {
	case payload := <-push.sent:
		var body struct {
			Title string `json:"title"`
			Data  struct {
				FromID   string `json:"fromId"`
				FromNick string `json:"fromNick"`
			} `json:"data"`
		}
		if err := json.Unmarshal(payload, &body); err != nil {
			t.Fatal(err)
		}
		if body.Title != "Bob" || body.Data.FromNick != "Bob" {
			t.Fatalf("push title = %q, data = %+v", body.Title, body.Data)
		}
		if body.Data.FromID != "bob:remote.test" {
			t.Fatalf("push fromId = %q", body.Data.FromID)
		}
	case <-time.After(time.Second):
		t.Fatal("no push for the offline member")
	}
}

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
	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	join, err := s.JoinFederatedGroupCall(ctx, "remote.test", "bob:remote.test", chat.ID, "Bob")
	if err != nil {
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
	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	join, err := s.JoinFederatedGroupCall(ctx, "remote.test", "bob:remote.test", chat.ID, "Bob")
	if err != nil {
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

	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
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
	if _, ok := s.store.LatestGroupCallKey(ctx, "call-1"); ok {
		t.Fatal("the replica stored a local key instead of proxying it")
	}
}

func TestLatestGroupCallKeyProxiesReplica(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	if err := s.store.UpsertFederatedGroupCall(context.Background(), &model.GroupCall{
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
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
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
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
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
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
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
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	otherChat := &model.Chat{
		ID: "chat-2", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.store.CreateRemoteChat(ctx, otherChat); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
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

	if _, ok := s.store.EndGroupCall(ctx, "call-1", "empty", time.Now().UTC()); !ok {
		t.Fatal("end failed")
	}
	if err := s.ApplyFederatedGroupCallKeyEvent(ctx, "remote.test", chat.ID, "call-1", 2, envelopes); !errors.Is(err, ErrGroupCallNotActive) {
		t.Fatalf("ended call = %v, want ErrGroupCallNotActive", err)
	}
}

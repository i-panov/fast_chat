package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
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
	if _, err := s.repos.Users.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour); err != nil {
		t.Fatal(err)
	}
	chat := &model.Chat{
		ID: "chat-replica", Type: chatTypeGroup, Name: "team",
		Members:      []string{"alice:remote.test", "bob:localhost:8080"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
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
	if join.Token == "" || join.Call.ID == "" || join.Call.Status != model.GroupCallStatusActive {
		t.Fatalf("join = %+v", join)
	}
	if join.Call.StartedBy != "bob:remote.test" {
		t.Fatalf("startedBy = %q", join.Call.StartedBy)
	}

	messages, _, _, err := s.repos.Messages.GetMessagesPaginatedE(ctx, chat.ID, 10, "")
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
	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.repos.Chats.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.JoinFederatedGroupCall(ctx, "remote.test", "bob:remote.test", chat.ID, "Bob"); err != nil {
		t.Fatal(err)
	}

	messages, _, _, err := s.repos.Messages.GetMessagesPaginatedE(ctx, chat.ID, 10, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) != 1 || messages[0].Kind != model.MessageKindGroupCall {
		t.Fatalf("messages = %+v", messages)
	}
	if err := s.testDB().Where("id = ?", messages[0].ID).Delete(&model.Message{}).Error; err != nil {
		t.Fatal(err)
	}

	// Rejoining the same call recreates the lost card; the remote starter has
	// no local users row, so only the join-supplied display name is available.
	if _, err := s.JoinFederatedGroupCall(ctx, "remote.test", "bob:remote.test", chat.ID, "Bob"); err != nil {
		t.Fatal(err)
	}
	messages, _, _, err = s.repos.Messages.GetMessagesPaginatedE(ctx, chat.ID, 10, "")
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
	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.repos.Chats.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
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

	messages, _, _, err := s.repos.Messages.GetMessagesPaginatedE(ctx, chat.ID, 10, "")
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
	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.repos.Chats.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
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
	if err := s.repos.Chats.CreateRemoteChat(ctx, replica); err != nil {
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

	bot, err := s.repos.Users.CreateUser(ctx, "bot@test.local", "bot", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.testDB().Model(&model.User{}).Where("id = ?", bot.ID).
		Update("is_bot", true).Error; err != nil {
		t.Fatal(err)
	}
	bob, err := s.repos.Users.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat := &model.Chat{
		ID: "chat-replica", Type: chatTypeGroup,
		Members:      []string{bot.ID, bob.ID},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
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
	if err := s.repos.Chats.CreateRemoteChat(ctx, other); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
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
	if _, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID); ok {
		t.Fatal("a failed join cache left an active replica")
	}
}

func TestJoinGroupCallRejectsLocalNonMemberOfReplica(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	ctx := context.Background()
	carol, err := s.repos.Users.CreateUser(ctx, "carol@test.local", "carol", "localhost:8080", time.Hour)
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
	if _, ok := s.repos.GroupCalls.GetActiveGroupCall(context.Background(), chatID); ok {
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
	replica, ok := s.repos.GroupCalls.GetActiveGroupCall(context.Background(), chatID)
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
	if _, ok := s.repos.GroupCalls.GetGroupCall(context.Background(), view.Call.ID); ok {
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
	replica, ok := s.repos.GroupCalls.GetActiveGroupCall(context.Background(), chatID)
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

package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"testing"
	"time"

	"fast_chat/calls"
	"fast_chat/config"
	"fast_chat/federation"
	"fast_chat/model"
)

func TestMapFederatedGroupCallErrorUnified(t *testing.T) {
	cases := []struct {
		name         string
		err          error
		keyOperation bool
		want         error
	}{
		{"full", &federation.StatusError{Status: http.StatusConflict, Body: `{"code":"group-call-full"}`}, false, ErrGroupCallFull},
		{"ended", &federation.StatusError{Status: http.StatusConflict, Body: `{"code":"group-call-ended"}`}, false, ErrGroupCallEnded},
		{"not group", &federation.StatusError{Status: http.StatusBadRequest, Body: `{"code":"group-call-not-group"}`}, false, ErrGroupCallNotGroup},
		{"unavailable", &federation.StatusError{Status: http.StatusServiceUnavailable, Body: `{"code":"group-call-unavailable"}`}, false, ErrGroupCallUnavailable},
		{"bot", &federation.StatusError{Status: http.StatusForbidden, Body: `{"code":"group-call-has-bot"}`}, false, ErrGroupCallBotMember},
		{"not federated", &federation.StatusError{Status: http.StatusServiceUnavailable, Body: `{"code":"group-call-not-federated"}`}, false, ErrGroupCallNotFederated},
		{"busy caller", &federation.StatusError{Status: http.StatusConflict, Body: `{"code":"busy-caller"}`}, false, calls.ErrBusyCaller},
		{"not participant", &federation.StatusError{Status: http.StatusForbidden, Body: `{"code":"not-participant"}`}, false, ErrNotParticipant},
		{"chat not found non-key", &federation.StatusError{Status: http.StatusNotFound, Body: `{"code":"chat-not-found"}`}, false, ErrGroupCallUnavailable},
		{"chat not found legacy body", &federation.StatusError{Status: http.StatusNotFound, Body: `{"error":"chat not found"}`}, false, ErrGroupCallUnavailable},
		{"chat not found key path", &federation.StatusError{Status: http.StatusNotFound, Body: `{"code":"chat-not-found"}`}, true, ErrGroupCallUnavailable},
		{"key not found code", &federation.StatusError{Status: http.StatusNotFound, Body: `{"code":"group-call-key-not-found"}`}, true, ErrGroupCallKeyNotFound},
		{"key not found code non-key", &federation.StatusError{Status: http.StatusNotFound, Body: `{"code":"group-call-key-not-found"}`}, false, ErrGroupCallKeyNotFound},
		{"key stale", &federation.StatusError{Status: http.StatusConflict, Body: `{"code":"group-call-key-stale"}`}, true, ErrGroupCallKeyStale},
		{"uncoded 404 non-key", &federation.StatusError{Status: http.StatusNotFound}, false, ErrGroupCallUnavailable},
		{"uncoded 404 key", &federation.StatusError{Status: http.StatusNotFound}, true, ErrGroupCallKeyNotFound},
		{"no protocol", fmt.Errorf("protocol: %w", federation.ErrNoCommonProtocol), false, ErrGroupCallNotFederated},
		{"local not-federated passthrough", ErrGroupCallNotFederated, false, ErrGroupCallNotFederated},
		{"local not-federated passthrough key", ErrGroupCallNotFederated, true, ErrGroupCallNotFederated},
		{"non-status passthrough", errFederatedTestBoom, false, ErrGroupCallUnavailable},
		{"non-status passthrough key", errFederatedTestBoom, true, ErrGroupCallUnavailable},
	}

	for _, c := range cases {
		if got := mapFederatedGroupCallError(c.err, c.keyOperation); !errors.Is(got, c.want) {
			t.Errorf("%s: mapFederatedGroupCallError(%v, keyOperation=%v) = %v, want %v",
				c.name, c.err, c.keyOperation, got, c.want)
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
	if replica, ok := s.repos.GroupCalls.GetActiveGroupCall(context.Background(), chatID); !ok || replica.ID != "call-1" {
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
	if _, ok := s.repos.GroupCalls.GetActiveGroupCall(context.Background(), chatID); ok {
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
	if _, ok := s.repos.GroupCalls.GetActiveGroupCall(context.Background(), chatID); ok {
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

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.repos.Chats.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.JoinGroupCall(ctx, alice.ID, chat.ID); err != nil {
		t.Fatal(err)
	}
	call, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chat.ID)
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

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.repos.Chats.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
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

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.repos.Chats.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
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

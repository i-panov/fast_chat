package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"fast_chat/calls"
	"fast_chat/model"
)

// fakeFederationClient serves a canned catch-up response.
type fakeFederationClient struct {
	response SyncFederatedResponse
	requests []string
}

func (f *fakeFederationClient) URL(remoteServer, path string) string {
	return "https://" + remoteServer + path
}

func (f *fakeFederationClient) Request(_ context.Context, _, urlStr string, _ any) ([]byte, error) {
	f.requests = append(f.requests, urlStr)

	return json.Marshal(f.response)
}

// The catch-up applies what the peer reports: the chat is created locally and
// the messages of the peer land in it.
func TestCatchupAppliesThePeerDelta(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	created := time.Now().UTC().Add(-time.Minute)

	client := &fakeFederationClient{
		response: SyncFederatedResponse{
			ServerNow: created.Add(time.Second),
			Chats: []FederatedChatDTO{{
				ID:        "chat-1",
				Type:      "private",
				Members:   []string{"alice:localhost:8080", "bob:remote.test"},
				CreatedAt: created,
			}},
			Messages: []model.Message{{
				ID:        "msg-1",
				ChatID:    "chat-1",
				FromID:    "bob:remote.test",
				FromNick:  "bob",
				Text:      "hello",
				CreatedAt: created,
			}},
		},
	}

	s.SetFederationClient(client)

	s.catchupPeer(ctx, "remote.test")

	chat, ok := s.repos.Chats.GetChat(ctx, "chat-1")
	if !ok {
		t.Fatal("the chat of the peer was not created")
	}

	if chat.RemoteServer != "remote.test" {
		t.Errorf("remote server = %q, want %q", chat.RemoteServer, "remote.test")
	}

	if len(chat.Members) != 2 {
		t.Errorf("members = %v, want two", chat.Members)
	}

	msg, err := s.repos.Messages.GetMessage(ctx, "chat-1", "msg-1")
	if err != nil {
		t.Fatalf("the message of the peer was not stored: %v", err)
	}

	if msg.Text != "hello" {
		t.Errorf("message text = %q, want %q", msg.Text, "hello")
	}

	// The cursor moved to the moment the peer reported.
	if cursor := s.repos.Federation.GetFederationCursor(ctx, "remote.test"); !cursor.After(created) {
		t.Errorf("cursor = %v, want a moment after %v", cursor, created)
	}
}

// The catch-up is idempotent: the same delta twice leaves one message.
func TestCatchupIsIdempotent(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	created := time.Now().UTC().Add(-time.Minute)

	client := &fakeFederationClient{
		response: SyncFederatedResponse{
			ServerNow: created.Add(time.Second),
			Chats: []FederatedChatDTO{{
				ID:        "chat-1",
				Type:      "private",
				Members:   []string{"alice:localhost:8080", "bob:remote.test"},
				CreatedAt: created,
			}},
			Messages: []model.Message{{
				ID:        "msg-1",
				ChatID:    "chat-1",
				FromID:    "bob:remote.test",
				FromNick:  "bob",
				Text:      "hello",
				CreatedAt: created,
			}},
		},
	}

	s.SetFederationClient(client)

	s.catchupPeer(ctx, "remote.test")
	s.catchupPeer(ctx, "remote.test")

	var count int64
	if err := s.testDB().Model(&model.Message{}).Where("id = ?", "msg-1").Count(&count).Error; err != nil {
		t.Fatal(err)
	}

	if count != 1 {
		t.Fatalf("stored %d copies of the message, want 1", count)
	}
}

// The peer is authoritative for the chat: a member that joined while this
// server was offline has to show up in the local membership.
func TestCatchupUpdatesTheChatMembers(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	chat := &model.Chat{
		ID: "group-catchup-members", Type: chatTypeGroup, Name: "team",
		OwnerID: "bob:remote.test", Members: []string{alice.ID, "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}

	client := &fakeFederationClient{
		response: SyncFederatedResponse{
			ServerNow: time.Now().UTC(),
			Chats: []FederatedChatDTO{{
				ID:        chat.ID,
				Type:      "group",
				OwnerID:   "bob:remote.test",
				Members:   []string{alice.ID, "bob:remote.test", "carol:remote.test"},
				CreatedAt: chat.CreatedAt,
			}},
		},
	}

	s.SetFederationClient(client)

	s.catchupPeer(ctx, "remote.test")

	updated, ok := s.repos.Chats.GetChat(ctx, chat.ID)
	if !ok {
		t.Fatal("the chat is gone")
	}

	if len(updated.Members) != 3 {
		t.Fatalf("members = %v, want three", updated.Members)
	}

	found := false
	for _, memberID := range updated.Members {
		if memberID == "carol:remote.test" {
			found = true
		}
	}

	if !found {
		t.Fatalf("the new member is missing: %v", updated.Members)
	}
}

// A peer that reports a chat without members would empty it locally. The
// report is broken in that case, so the membership stays untouched.
func TestCatchupKeepsTheMembersOfAnEmptyReport(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	chat, err := s.repos.Chats.CreateChat(ctx, alice.ID, "bob:remote.test", "remote.test")
	if err != nil {
		t.Fatal(err)
	}

	client := &fakeFederationClient{
		response: SyncFederatedResponse{
			ServerNow: time.Now().UTC(),
			Chats: []FederatedChatDTO{{
				ID:        chat.ID,
				Type:      "private",
				Members:   []string{},
				CreatedAt: chat.CreatedAt,
			}},
		},
	}

	s.SetFederationClient(client)

	s.catchupPeer(ctx, "remote.test")

	updated, ok := s.repos.Chats.GetChat(ctx, chat.ID)
	if !ok {
		t.Fatal("the chat is gone")
	}

	if len(updated.Members) != 2 {
		t.Fatalf("members = %v, want the two members", updated.Members)
	}
}

// The catch-up asks the peer for everything that changed since the last
// delta it took from it, and parks the cursor at what the peer reported.
func TestCatchupUsesTheCursor(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	since := time.Now().UTC().Add(-time.Hour).Truncate(time.Second)
	if err := s.repos.Federation.SetFederationCursor(ctx, "remote.test", since); err != nil {
		t.Fatal(err)
	}

	serverNow := time.Now().UTC().Truncate(time.Second)
	client := &fakeFederationClient{response: SyncFederatedResponse{ServerNow: serverNow}}
	s.SetFederationClient(client)

	s.catchupPeer(ctx, "remote.test")

	if len(client.requests) != 1 {
		t.Fatalf("made %d requests, want 1", len(client.requests))
	}

	parsed, err := url.Parse(client.requests[0])
	if err != nil {
		t.Fatal(err)
	}

	if got := parsed.Query().Get("since"); got != since.Format(time.RFC3339) {
		t.Errorf("since = %q, want %q", got, since.Format(time.RFC3339))
	}

	if cursor := s.repos.Federation.GetFederationCursor(ctx, "remote.test"); !cursor.Equal(serverNow) {
		t.Errorf("cursor = %v, want %v", cursor, serverNow)
	}
}

// An unparsable NextSince is not a reason to skip the rest of the backlog:
// the cursor must stay where the last applied page ended.
func TestCatchupKeepsTheCursorOnAnUnparsableNextSince(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	since := time.Now().UTC().Add(-time.Hour).Truncate(time.Second)
	if err := s.repos.Federation.SetFederationCursor(ctx, "remote.test", since); err != nil {
		t.Fatal(err)
	}

	client := &fakeFederationClient{response: SyncFederatedResponse{
		ServerNow:   time.Now().UTC(),
		NextSince:   "not-a-timestamp",
		NextSinceID: "row-1",
	}}
	s.SetFederationClient(client)

	s.catchupPeer(ctx, "remote.test")

	if cursor := s.repos.Federation.GetFederationCursor(ctx, "remote.test"); !cursor.Equal(since) {
		t.Errorf("cursor = %v, want the unchanged %v", cursor, since)
	}
}

// The participant→owner direction of a locally owned group is covered by the
// catch-up as well: after the outbox gives up, the participant's copy is the
// only one left.
func TestCatchupAppliesParticipantMessageToOwnedGroup(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	if _, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour); err != nil {
		t.Fatal(err)
	}

	chat := &model.Chat{
		ID:        "group-1",
		Type:      "group",
		OwnerID:   "alice:localhost:8080",
		Members:   []string{"alice:localhost:8080", "bob:remote.test"},
		CreatedAt: time.Now().UTC().Add(-time.Minute),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}

	created := time.Now().UTC().Add(-time.Minute)
	client := &fakeFederationClient{response: SyncFederatedResponse{
		ServerNow: time.Now().UTC(),
		Messages: []model.Message{{
			ID:        "msg-1",
			ChatID:    "group-1",
			FromID:    "bob:remote.test",
			FromNick:  "bob",
			Text:      "hello from the participant",
			CreatedAt: created,
		}},
	}}
	s.SetFederationClient(client)

	s.catchupPeer(ctx, "remote.test")

	if _, err := s.repos.Messages.GetMessage(ctx, "group-1", "msg-1"); err != nil {
		t.Fatalf("the participant message was not applied to the owned group: %v", err)
	}
}

// The same delta must not let the peer write for a user of another server in
// a chat this server owns.
func TestCatchupRejectsForeignAuthorInOwnedGroup(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	if _, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour); err != nil {
		t.Fatal(err)
	}

	chat := &model.Chat{
		ID:        "group-1",
		Type:      "group",
		OwnerID:   "alice:localhost:8080",
		Members:   []string{"alice:localhost:8080", "bob:remote.test", "carol:evil.test"},
		CreatedAt: time.Now().UTC().Add(-time.Minute),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}

	created := time.Now().UTC().Add(-time.Minute)
	client := &fakeFederationClient{response: SyncFederatedResponse{
		ServerNow: time.Now().UTC(),
		Messages: []model.Message{{
			ID:        "msg-1",
			ChatID:    "group-1",
			FromID:    "carol:evil.test",
			FromNick:  "carol",
			Text:      "forged",
			CreatedAt: created,
		}},
	}}
	s.SetFederationClient(client)

	s.catchupPeer(ctx, "remote.test")

	if _, err := s.repos.Messages.GetMessage(ctx, "group-1", "msg-1"); err == nil {
		t.Fatal("the peer wrote a message for a user of another server")
	}
}

// A delta row whose thread id collides with a thread of another chat fails
// forever; it must be skipped instead of pinning the peer's cursor.
func TestCatchupSkipsAPoisonedThreadRow(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	// The thread exists, but belongs to another chat: the row can never be
	// applied, no matter how often it is retried.
	if _, err := s.repos.Threads.UpsertRemoteThread(ctx, &model.Thread{
		ID: "foreign-thread", ChatID: "another-chat", CreatedAt: time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}

	created := time.Now().UTC().Add(-time.Minute)
	client := &fakeFederationClient{response: SyncFederatedResponse{
		ServerNow: time.Now().UTC(),
		Chats: []FederatedChatDTO{{
			ID:        "chat-1",
			Type:      "private",
			Members:   []string{"alice:localhost:8080", "bob:remote.test"},
			CreatedAt: created,
		}},
		Messages: []model.Message{{
			ID:        "msg-1",
			ChatID:    "chat-1",
			ThreadID:  "foreign-thread",
			FromID:    "bob:remote.test",
			FromNick:  "bob",
			Text:      "poisoned",
			CreatedAt: created,
		}},
	}}
	s.SetFederationClient(client)

	s.catchupPeer(ctx, "remote.test")

	// The row is skipped as permanent, so the cursor still advances and the
	// chat of the peer keeps flowing.
	if cursor := s.repos.Federation.GetFederationCursor(ctx, "remote.test"); !cursor.After(created) {
		t.Errorf("cursor = %v, want it past %v (the poisoned row pinned it)", cursor, created)
	}

	if _, err := s.repos.Messages.GetMessage(ctx, "chat-1", "msg-1"); err == nil {
		t.Fatal("the poisoned row was applied")
	}
}

func TestCatchupAppliesActiveGroupCallReplica(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Minute)

	view := &GroupCallView{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status:         model.GroupCallStatusActive,
		ParticipantIDs: []string{"bob:remote.test"},
	}
	created := &FederatedChatDTO{
		ID: "chat-1", Type: "group", OwnerID: "bob:remote.test",
		Members:   []string{"alice:localhost:8080", "bob:remote.test"},
		CreatedAt: started, ActiveGroupCall: view,
	}
	if !s.ensureRemoteChat(ctx, "remote.test", created) {
		t.Fatal("chat was not applied")
	}

	call, found := s.repos.GroupCalls.GetActiveGroupCall(ctx, "chat-1")
	if !found || call.ID != "call-1" || call.OwnerServer != "remote.test" {
		t.Fatalf("call = %+v, found = %v", call, found)
	}
	if !slices.Equal(call.ParticipantIDs, []string{"bob:remote.test"}) {
		t.Fatalf("participant ids = %v", call.ParticipantIDs)
	}

	// The next delta says the call is gone: the replica must end.
	update := &FederatedChatDTO{
		ID: "chat-1", Type: "group", Members: []string{"alice:localhost:8080", "bob:remote.test"},
		CreatedAt: started,
	}
	if !s.ensureRemoteChat(ctx, "remote.test", update) {
		t.Fatal("chat update was not applied")
	}
	if _, found := s.repos.GroupCalls.GetActiveGroupCall(ctx, "chat-1"); found {
		t.Fatal("replica call is still active")
	}
}

func TestFederatedChatsIncludesActiveGroupCallOnlyForOwner(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	started := time.Now().UTC()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	local, err := s.repos.Chats.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.repos.GroupCalls.CreateGroupCall(ctx, local.ID, alice.ID, "call-local", "card-local"); err != nil {
		t.Fatal(err)
	}
	replicaID := "chat-replica"
	if err := s.repos.Chats.CreateRemoteChat(ctx, &model.Chat{
		ID: replicaID, Type: chatTypeGroup, Members: []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-replica", ChatID: replicaID, Room: "chat:" + replicaID,
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	private, err := s.repos.Chats.CreateChat(ctx, alice.ID, "bob:remote.test", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.repos.GroupCalls.CreateGroupCall(ctx, private.ID, alice.ID, "call-private", "card-private"); err != nil {
		t.Fatal(err)
	}

	chats, err := s.federatedChats(ctx, []string{local.ID, replicaID, private.ID})
	if err != nil {
		t.Fatal(err)
	}
	if len(chats) != 3 {
		t.Fatalf("chats = %+v", chats)
	}
	for _, chat := range chats {
		if chat.ID == local.ID && chat.ActiveGroupCall == nil {
			t.Fatal("the owner chat is missing its active call")
		}
		if chat.ID == replicaID && chat.ActiveGroupCall != nil {
			t.Fatal("a replica must not leak its cached call")
		}
		if chat.ID == private.ID && chat.ActiveGroupCall != nil {
			t.Fatal("a private chat must not advertise a group call")
		}
	}
}

func TestCatchupKeepsNewerReplicaOverStaleCatchupView(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.repos.Chats.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup, Members: []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-new", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	ok := s.ensureRemoteChat(ctx, "remote.test", &FederatedChatDTO{
		ID: "chat-1", Type: "group", Members: []string{"alice:localhost:8080", "bob:remote.test"},
		CreatedAt: started,
		ActiveGroupCall: &GroupCallView{
			ID: "call-old", ChatID: "chat-1", Room: "chat:chat-1",
			StartedBy: "bob:remote.test", StartedAt: started.Add(-time.Minute),
			Status: model.GroupCallStatusActive,
		},
	})
	if !ok {
		t.Fatal("a stale replica update must count as an applied chat")
	}

	active, found := s.repos.GroupCalls.GetActiveGroupCall(ctx, "chat-1")
	if !found || active.ID != "call-new" {
		t.Fatalf("active = %+v, want call-new", active)
	}
	if !slices.Equal(active.ParticipantIDs, []string{"bob:remote.test"}) {
		t.Fatalf("participant ids = %v", active.ParticipantIDs)
	}
}

func TestCatchupDoesNotResurrectEndedReplicaCall(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Minute)
	endedAt := time.Now().UTC()
	members := []string{"alice:localhost:8080", "bob:remote.test"}

	if err := s.repos.Chats.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup, Members: members,
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: "bob:remote.test", StartedAt: started,
		EndedAt: &endedAt, Status: model.GroupCallStatusEnded, EndReason: "empty",
		OwnerServer: "remote.test", ParticipantIDs: []string{"bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	dto := &FederatedChatDTO{
		ID: "chat-1", Type: "group", Members: members, CreatedAt: started,
		ActiveGroupCall: &GroupCallView{
			ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
			StartedBy: "bob:remote.test", StartedAt: started,
			Status:         model.GroupCallStatusActive,
			ParticipantIDs: []string{"bob:remote.test"},
		},
	}
	if !s.ensureRemoteChat(ctx, "remote.test", dto) {
		t.Fatal("a stale active view must be a deliberate skip")
	}

	call, found := s.repos.GroupCalls.GetGroupCall(ctx, "call-1")
	if !found || call.Status != model.GroupCallStatusEnded || call.EndReason != "empty" {
		t.Fatalf("call = %+v, found = %v; an ended replica was resurrected", call, found)
	}
	if events := countRecordedEvents(recorder, eventGroupCallUpdated); events != 0 {
		t.Fatalf("group_call_updated events = %d, want none", events)
	}
}

func countRecordedEvents(recorder *eventRecorder, name string) int {
	count := 0
	for _, event := range recorder.all() {
		if event.Event.Event == name {
			count++
		}
	}

	return count
}

func chatByID(t *testing.T, svc *Service, chatID string) *model.Chat {
	t.Helper()

	chat, ok := svc.repos.Chats.GetChat(context.Background(), chatID)
	if !ok {
		t.Fatalf("chat %s is missing", chatID)
	}

	return chat
}

type sfuCallCounter struct {
	participantCalls       int
	roomExistsCalls        int
	removeParticipantCalls int
	closeRoomCalls         int
}

func (c *sfuCallCounter) Participants(context.Context, string) ([]calls.LiveKitParticipant, error) {
	c.participantCalls++
	return nil, nil
}

func (c *sfuCallCounter) RemoveParticipant(context.Context, string, string) error {
	c.removeParticipantCalls++
	return nil
}

func (c *sfuCallCounter) RoomExists(context.Context, string) (bool, error) {
	c.roomExistsCalls++
	return false, nil
}

func (c *sfuCallCounter) CloseRoom(context.Context, string) error {
	c.closeRoomCalls++
	return nil
}

// A message restored by the catch-up carries the timestamp it was sent with.
// It must still reach a client that synced after that moment: the client delta
// orders by updated_at, so that is the instant the row was applied.
func TestCatchupMessageReachesAClientSyncedAfterItWasSent(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.repos.Chats.CreateChat(ctx, alice.ID, "bob:remote.test", "remote.test")
	if err != nil {
		t.Fatal(err)
	}

	sent := time.Now().UTC().Add(-time.Hour).Truncate(time.Microsecond)
	cursor := time.Now().UTC().Add(-10 * time.Minute)

	client := &fakeFederationClient{
		response: SyncFederatedResponse{
			ServerNow: time.Now().UTC(),
			Messages: []model.Message{{
				ID: "msg-1", ChatID: chat.ID, FromID: "bob:remote.test", FromNick: "bob", Text: "hello", CreatedAt: sent,
			}},
		},
	}

	s.SetFederationClient(client)

	s.catchupPeer(ctx, "remote.test")

	resp, err := s.Sync(ctx, alice.ID, cursor, "", 0)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(resp.Messages) != 1 || resp.Messages[0].ID != "msg-1" {
		t.Fatalf("a message applied behind the cursor is missing from the client delta: %+v", resp.Messages)
	}
	if !resp.Messages[0].CreatedAt.Equal(sent) {
		t.Errorf("created_at = %s, want the source timestamp %s kept", resp.Messages[0].CreatedAt, sent)
	}
}

// A chat report is attacker-controlled input. A forged row must neither
// create a chat this server would never mint nor re-own a third server's
// group, and the row is skipped for good rather than retried.
func TestCatchupRejectsForgedChatReports(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	created := time.Now().UTC().Add(-time.Hour)

	cases := []struct {
		name string
		chat FederatedChatDTO
	}{
		{
			"a self chat is minted by the server only",
			FederatedChatDTO{ID: "forged-self", Type: "self", OwnerID: "alice:localhost:8080",
				Members: []string{"alice:localhost:8080"}, CreatedAt: created},
		},
		{
			"a private chat has one member per side",
			FederatedChatDTO{ID: "forged-private", Type: "private",
				Members: []string{"alice:localhost:8080", "bob:remote.test", "carol:evil.test"}, CreatedAt: created},
		},
		{
			"a member must be a user id",
			FederatedChatDTO{ID: "forged-member", Type: "private",
				Members: []string{"alice:localhost:8080", "bo b:remote.test"}, CreatedAt: created},
		},
		{
			"a group of a third server is not this peer's to report",
			FederatedChatDTO{ID: "forged-owner", Type: "group", OwnerID: "carol:evil.test",
				Members: []string{"carol:evil.test", "bob:remote.test"}, CreatedAt: created},
		},
		{
			"a group whose owner is not among its members",
			FederatedChatDTO{ID: "forged-ghost", Type: "group", OwnerID: "bob:remote.test",
				Members: []string{"alice:localhost:8080", "carol:remote.test"}, CreatedAt: created},
		},
		{
			"an id that cannot be a path segment",
			FederatedChatDTO{ID: "forged?id", Type: "private",
				Members: []string{"alice:localhost:8080", "bob:remote.test"}, CreatedAt: created},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if skipped := s.ensureRemoteChatAt(ctx, "remote.test", &tc.chat, time.Time{}); !skipped {
				t.Errorf("the forged report was retried instead of skipped")
			}
			if _, ok := s.repos.Chats.GetChat(ctx, tc.chat.ID); ok {
				t.Fatalf("the forged chat %q was stored", tc.chat.ID)
			}
		})
	}
}

// A private replica and a locally owned group the peer participates in stay
// acceptable: the validation must not cut real federation traffic.
func TestCatchupAcceptsRealChatReports(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	created := time.Now().UTC().Add(-time.Hour)

	priv := FederatedChatDTO{ID: "real-private", Type: "private",
		Members: []string{"alice:localhost:8080", "bob:remote.test"}, CreatedAt: created}
	if skipped := s.ensureRemoteChatAt(ctx, "remote.test", &priv, time.Time{}); !skipped {
		t.Fatal("a valid private replica was not created")
	}
	if _, ok := s.repos.Chats.GetChat(ctx, "real-private"); !ok {
		t.Fatal("the private replica is missing")
	}

	localOwner, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	group, err := s.repos.Chats.CreateGroupChat(ctx, "team", localOwner.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}

	report := FederatedChatDTO{ID: group.ID, Type: chatTypeGroup, OwnerID: localOwner.ID,
		Members: []string{localOwner.ID, "bob:remote.test"}, Name: "team", CreatedAt: created}
	if skipped := s.ensureRemoteChatAt(ctx, "remote.test", &report, time.Time{}); !skipped {
		t.Fatal("the local group report was rejected")
	}
}

// The rename limit is in runes: 35 Cyrillic letters fit the 60-rune group
// name and must not be rejected because they are 70 bytes.
func TestRenameFederatedGroupCountsRunes(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	chat := &model.Chat{
		ID: "group-runes", Type: chatTypeGroup, Name: "old",
		Members: []string{"alice:localhost:8080", "bob:remote.test"}, RemoteServer: "remote.test",
		CreatedAt: time.Now().UTC(),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}

	name := strings.Repeat("я", 35)
	if _, err := s.RenameFederatedGroup(ctx, chat.ID, name); err != nil {
		t.Fatalf("a 35-rune Cyrillic name was rejected: %v", err)
	}

	if _, err := s.RenameFederatedGroup(ctx, chat.ID, strings.Repeat("я", groupNameMaxLen+1)); !errors.Is(err, ErrGroupNameInvalid) {
		t.Fatalf("an over-long name err = %v, want ErrGroupNameInvalid", err)
	}
}

// An edit the live relay lost is replayed by the catch-up: the replica takes
// the corrected text, keeps the source instant for ordering, and moves
// updated_at to the apply instant so local clients download the correction.
func TestCatchupAppliesEdits(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	chat := &model.Chat{
		ID: "c1", Members: []string{"a:localhost:8080", "b:remote.test"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC().Add(-time.Hour),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SendFederatedMessage(ctx, chat, &FederatedInboundMessage{
		ID: "m1", FromID: "b:remote.test", FromNick: "b", Text: "original",
	}, MaxMessageLen); err != nil {
		t.Fatal(err)
	}

	edited := time.Now().UTC().Add(-time.Minute).Truncate(time.Microsecond)
	client := &fakeFederationClient{
		response: SyncFederatedResponse{
			ServerNow: time.Now().UTC(),
			Edits: []FederatedEditDTO{{
				ChatID: "c1", MessageID: "m1", Text: "corrected", EditedAt: edited,
			}},
		},
	}
	s.SetFederationClient(client)

	s.catchupPeer(ctx, "remote.test")

	msg, err := s.repos.Messages.GetMessage(ctx, "c1", "m1")
	if err != nil {
		t.Fatal(err)
	}
	if msg.Text != "corrected" {
		t.Fatalf("text = %q, want the corrected one", msg.Text)
	}
	if msg.EditedAt == nil || !msg.EditedAt.Equal(edited) {
		t.Fatalf("editedAt = %v, want the source instant %v", msg.EditedAt, edited)
	}
	if !msg.UpdatedAt.After(edited) {
		t.Fatalf("updated_at = %v, want the apply instant after %v", msg.UpdatedAt, edited)
	}

	// A replay older than the applied edit changes nothing.
	staleClient := &fakeFederationClient{
		response: SyncFederatedResponse{
			ServerNow: time.Now().UTC(),
			Edits: []FederatedEditDTO{{
				ChatID: "c1", MessageID: "m1", Text: "stale", EditedAt: edited.Add(-time.Minute),
			}},
		},
	}
	s.SetFederationClient(staleClient)

	s.catchupPeer(ctx, "remote.test")

	msg, err = s.repos.Messages.GetMessage(ctx, "c1", "m1")
	if err != nil {
		t.Fatal(err)
	}
	if msg.Text != "corrected" {
		t.Fatalf("a stale replay overwrote the text: %q", msg.Text)
	}
}

// An edit of a local user's message cannot come from the peer, and an edit of
// a message this replica never had is skipped for good: both would otherwise
// wedge or corrupt the local state.
func TestCatchupSkipsUnauthorisedAndUnknownEdits(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat := &model.Chat{
		ID: "group-catchup-members", Type: chatTypeGroup, Name: "team",
		OwnerID: "bob:remote.test", Members: []string{alice.ID, "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.repos.Messages.AddMessage(ctx, chat.ID, "", alice.ID, "alice", "mine", "m1", "", nil, false, ""); err != nil {
		t.Fatal(err)
	}

	edited := time.Now().UTC().Add(-time.Minute).Truncate(time.Microsecond)
	client := &fakeFederationClient{
		response: SyncFederatedResponse{
			ServerNow: time.Now().UTC(),
			Edits: []FederatedEditDTO{
				{ChatID: chat.ID, MessageID: "m1", Text: "hijacked", EditedAt: edited},
				{ChatID: chat.ID, MessageID: "missing", Text: "ghost", EditedAt: edited},
			},
		},
	}
	s.SetFederationClient(client)

	s.catchupPeer(ctx, "remote.test")

	msg, err := s.repos.Messages.GetMessage(ctx, chat.ID, "m1")
	if err != nil {
		t.Fatal(err)
	}
	if msg.Text != "mine" {
		t.Fatalf("a peer edited a local author's message: %q", msg.Text)
	}

	// The skipped rows must not pin the cursor: the page counted as applied
	// and the cursor moved to the peer's clock.
	if cursor := s.repos.Federation.GetFederationCursor(ctx, "remote.test"); cursor.IsZero() {
		t.Fatal("the cursor did not advance past a page of skipped edits")
	}
}

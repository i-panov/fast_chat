package service

import (
	"context"
	"encoding/json"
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

	chat, ok := s.store.GetChat(ctx, "chat-1")
	if !ok {
		t.Fatal("the chat of the peer was not created")
	}

	if chat.RemoteServer != "remote.test" {
		t.Errorf("remote server = %q, want %q", chat.RemoteServer, "remote.test")
	}

	if len(chat.Members) != 2 {
		t.Errorf("members = %v, want two", chat.Members)
	}

	msg, err := s.store.GetMessage(ctx, "chat-1", "msg-1")
	if err != nil {
		t.Fatalf("the message of the peer was not stored: %v", err)
	}

	if msg.Text != "hello" {
		t.Errorf("message text = %q, want %q", msg.Text, "hello")
	}

	// The cursor moved to the moment the peer reported.
	if cursor := s.store.GetFederationCursor(ctx, "remote.test"); !cursor.After(created) {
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
	if err := s.store.DB().Model(&model.Message{}).Where("id = ?", "msg-1").Count(&count).Error; err != nil {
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

	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	chat, err := s.store.CreateChat(ctx, alice.ID, "bob:remote.test", "remote.test")
	if err != nil {
		t.Fatal(err)
	}

	client := &fakeFederationClient{
		response: SyncFederatedResponse{
			ServerNow: time.Now().UTC(),
			Chats: []FederatedChatDTO{{
				ID:        chat.ID,
				Type:      "private",
				Members:   []string{alice.ID, "bob:remote.test", "carol:remote.test"},
				CreatedAt: chat.CreatedAt,
			}},
		},
	}

	s.SetFederationClient(client)

	s.catchupPeer(ctx, "remote.test")

	updated, ok := s.store.GetChat(ctx, chat.ID)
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

	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	chat, err := s.store.CreateChat(ctx, alice.ID, "bob:remote.test", "remote.test")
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

	updated, ok := s.store.GetChat(ctx, chat.ID)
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
	if err := s.store.SetFederationCursor(ctx, "remote.test", since); err != nil {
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

	if cursor := s.store.GetFederationCursor(ctx, "remote.test"); !cursor.Equal(serverNow) {
		t.Errorf("cursor = %v, want %v", cursor, serverNow)
	}
}

// An unparsable NextSince is not a reason to skip the rest of the backlog:
// the cursor must stay where the last applied page ended.
func TestCatchupKeepsTheCursorOnAnUnparsableNextSince(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	since := time.Now().UTC().Add(-time.Hour).Truncate(time.Second)
	if err := s.store.SetFederationCursor(ctx, "remote.test", since); err != nil {
		t.Fatal(err)
	}

	client := &fakeFederationClient{response: SyncFederatedResponse{
		ServerNow:   time.Now().UTC(),
		NextSince:   "not-a-timestamp",
		NextSinceID: "row-1",
	}}
	s.SetFederationClient(client)

	s.catchupPeer(ctx, "remote.test")

	if cursor := s.store.GetFederationCursor(ctx, "remote.test"); !cursor.Equal(since) {
		t.Errorf("cursor = %v, want the unchanged %v", cursor, since)
	}
}

// The participant→owner direction of a locally owned group is covered by the
// catch-up as well: after the outbox gives up, the participant's copy is the
// only one left.
func TestCatchupAppliesParticipantMessageToOwnedGroup(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	if _, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour); err != nil {
		t.Fatal(err)
	}

	chat := &model.Chat{
		ID:        "group-1",
		Type:      "group",
		OwnerID:   "alice:localhost:8080",
		Members:   []string{"alice:localhost:8080", "bob:remote.test"},
		CreatedAt: time.Now().UTC().Add(-time.Minute),
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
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

	if _, err := s.store.GetMessage(ctx, "group-1", "msg-1"); err != nil {
		t.Fatalf("the participant message was not applied to the owned group: %v", err)
	}
}

// The same delta must not let the peer write for a user of another server in
// a chat this server owns.
func TestCatchupRejectsForeignAuthorInOwnedGroup(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	if _, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour); err != nil {
		t.Fatal(err)
	}

	chat := &model.Chat{
		ID:        "group-1",
		Type:      "group",
		OwnerID:   "alice:localhost:8080",
		Members:   []string{"alice:localhost:8080", "bob:remote.test", "carol:evil.test"},
		CreatedAt: time.Now().UTC().Add(-time.Minute),
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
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

	if _, err := s.store.GetMessage(ctx, "group-1", "msg-1"); err == nil {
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
	if _, err := s.store.UpsertRemoteThread(ctx, &model.Thread{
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
	if cursor := s.store.GetFederationCursor(ctx, "remote.test"); !cursor.After(created) {
		t.Errorf("cursor = %v, want it past %v (the poisoned row pinned it)", cursor, created)
	}

	if _, err := s.store.GetMessage(ctx, "chat-1", "msg-1"); err == nil {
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
		ID: "chat-1", Type: "group", Members: []string{"alice:localhost:8080", "bob:remote.test"},
		CreatedAt: started, ActiveGroupCall: view,
	}
	if !s.ensureRemoteChat(ctx, "remote.test", created) {
		t.Fatal("chat was not applied")
	}

	call, found := s.store.GetActiveGroupCall(ctx, "chat-1")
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
	if _, found := s.store.GetActiveGroupCall(ctx, "chat-1"); found {
		t.Fatal("replica call is still active")
	}
}

func TestFederatedChatsIncludesActiveGroupCallOnlyForOwner(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	started := time.Now().UTC()

	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	local, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.store.CreateGroupCall(ctx, local.ID, alice.ID, "call-local", "card-local"); err != nil {
		t.Fatal(err)
	}
	replicaID := "chat-replica"
	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: replicaID, Type: chatTypeGroup, Members: []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-replica", ChatID: replicaID, Room: "chat:" + replicaID,
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	private, err := s.store.CreateChat(ctx, alice.ID, "bob:remote.test", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.store.CreateGroupCall(ctx, private.ID, alice.ID, "call-private", "card-private"); err != nil {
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

	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup, Members: []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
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

	active, found := s.store.GetActiveGroupCall(ctx, "chat-1")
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

	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup, Members: members,
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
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

	call, found := s.store.GetGroupCall(ctx, "call-1")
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

// A replica chat is owned by another server: a catch-up from a third peer
// must neither store a call nor notify the members.
func TestApplyFederatedChatGroupCallIgnoresOtherOwner(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:owner.test"},
		RemoteServer: "owner.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}

	view := &GroupCallView{
		ID: "call-1", ChatID: chat.ID, Room: "chat:" + chat.ID,
		StartedBy: "bob:owner.test", StartedAt: started,
		Status: model.GroupCallStatusActive, ParticipantIDs: []string{"bob:owner.test"},
	}
	if !s.applyFederatedChatGroupCall(ctx, "other.test", chat, view) {
		t.Fatal("a chat owned by another peer must be a deliberate skip")
	}

	if _, found := s.store.GetActiveGroupCall(ctx, chat.ID); found {
		t.Fatal("a peer that does not own the chat stored a call")
	}
	if events := len(recorder.all()); events != 0 {
		t.Fatalf("events = %d, want none", events)
	}
}

// An identical snapshot must not be rewritten: EndReason is outside the
// compared snapshot, so a write would clear the sentinel.
func TestApplyFederatedChatGroupCallSkipsUnchangedSnapshot(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chat.ID, Room: "chat:" + chat.ID,
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		PeakParticipants: 1, EndReason: "sentinel",
		ParticipantIDs: []string{"bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	view := &GroupCallView{
		ID: "call-1", ChatID: chat.ID, Room: "chat:" + chat.ID,
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, ParticipantCount: 1, PeakParticipants: 1,
		ParticipantIDs: []string{"bob:remote.test"},
	}
	if !s.applyFederatedChatGroupCall(ctx, "remote.test", chat, view) {
		t.Fatal("an unchanged snapshot must be a deliberate skip")
	}

	stored, found := s.store.GetGroupCall(ctx, "call-1")
	if !found {
		t.Fatal("the replica disappeared")
	}
	if stored.EndReason != "sentinel" {
		t.Fatalf("end reason = %q, want an untouched sentinel", stored.EndReason)
	}
	if events := countRecordedEvents(recorder, eventGroupCallUpdated); events != 0 {
		t.Fatalf("group_call_updated events = %d, want none", events)
	}
}

// The owner reporting no active call ends the replica once. Every later
// catch-up must be a no-op so the members do not receive repeated endings.
func TestCatchupEndsReplicaCallOnce(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()
	members := []string{"alice:localhost:8080", "bob:remote.test"}

	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup, Members: members,
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	dto := &FederatedChatDTO{ID: "chat-1", Type: "group", Members: members, CreatedAt: started}
	if !s.ensureRemoteChat(ctx, "remote.test", dto) {
		t.Fatal("chat update was not applied")
	}
	if _, found := s.store.GetActiveGroupCall(ctx, "chat-1"); found {
		t.Fatal("replica call is still active")
	}
	ended, found := s.store.GetGroupCall(ctx, "call-1")
	if !found || ended.Status != model.GroupCallStatusEnded {
		t.Fatalf("ended call = %+v, found = %v", ended, found)
	}
	if ended.EndReason != "replica_stale" {
		t.Fatalf("end reason = %q, want %q", ended.EndReason, "replica_stale")
	}

	// One broadcast reaches every member.
	if events := countRecordedEvents(recorder, eventGroupCallEnded); events != len(members) {
		t.Fatalf("group_call_ended events = %d, want one per member (%d)", events, len(members))
	}
	for _, event := range recorder.all() {
		if event.Event.Event != eventGroupCallEnded {
			continue
		}
		view, ok := event.Event.Data.(GroupCallView)
		if !ok || view.Status != model.GroupCallStatusEnded {
			t.Fatalf("ended event data = %#v", event.Event.Data)
		}
		if view.EndReason != "replica_stale" || view.EndedAt == nil {
			t.Fatalf("ended event = %+v, want replica_stale with an end time", view)
		}
	}

	if !s.ensureRemoteChat(ctx, "remote.test", dto) {
		t.Fatal("repeated chat update was not applied")
	}
	if events := countRecordedEvents(recorder, eventGroupCallEnded); events != len(members) {
		t.Fatalf("group_call_ended events after repeat = %d, want still %d", events, len(members))
	}
}

// A replica started after the owner produced the catch-up page is live: the
// page predates it, so an absent call in the snapshot must not end it.
func TestCatchupKeepsReplicaStartedAfterSnapshot(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	snapshotAt := time.Now().UTC().Add(-time.Minute)
	started := time.Now().UTC()
	members := []string{"alice:localhost:8080", "bob:remote.test"}

	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup, Members: members,
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	if !s.applyFederatedDelta(ctx, "remote.test", &SyncFederatedResponse{
		ServerNow: snapshotAt,
		Chats: []FederatedChatDTO{{
			ID: "chat-1", Type: "group", Members: members, CreatedAt: started,
		}},
	}) {

		t.Fatal("chat update was not applied")
	}

	if active, found := s.store.GetActiveGroupCall(ctx, "chat-1"); !found || active.ID != "call-1" {
		t.Fatalf("replica call = %+v, found = %v; want it left active", active, found)
	}
	if events := countRecordedEvents(recorder, eventGroupCallEnded); events != 0 {
		t.Fatalf("group_call_ended events = %d, want none", events)
	}
}

// A replica that started before the snapshot and is absent from it is stale:
// the owner is authoritative and the local call must end.
func TestCatchupEndsReplicaStartedBeforeSnapshot(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	snapshotAt := time.Now().UTC()
	started := snapshotAt.Add(-time.Minute)
	members := []string{"alice:localhost:8080", "bob:remote.test"}

	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup, Members: members,
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	if !s.applyFederatedDelta(ctx, "remote.test", &SyncFederatedResponse{
		ServerNow: snapshotAt,
		Chats: []FederatedChatDTO{{
			ID: "chat-1", Type: "group", Members: members, CreatedAt: started,
		}},
	}) {

		t.Fatal("chat update was not applied")
	}

	if _, found := s.store.GetActiveGroupCall(ctx, "chat-1"); found {
		t.Fatal("stale replica call is still active")
	}
	ended, found := s.store.GetGroupCall(ctx, "call-1")
	if !found || ended.Status != model.GroupCallStatusEnded || ended.EndReason != "replica_stale" {
		t.Fatalf("ended call = %+v, found = %v", ended, found)
	}
	if events := countRecordedEvents(recorder, eventGroupCallEnded); events != len(members) {
		t.Fatalf("group_call_ended events = %d, want one per member", events)
	}
}

// Comparing only the call id would leave the snapshot unchanged and skip the
// update the owner reported.
func TestCatchupAppliesChangedSnapshot(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()
	members := []string{"alice:localhost:8080", "bob:remote.test", "carol:remote.test"}

	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup, Members: members,
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		PeakParticipants: 1, ParticipantIDs: []string{"bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	view := &GroupCallView{
		ID: "call-1", Room: "chat:wire-room",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, ParticipantCount: 99, PeakParticipants: 2,
		ParticipantIDs: []string{"bob:remote.test", "carol:remote.test"},
	}
	dto := &FederatedChatDTO{
		ID: "chat-1", Type: "group", Members: members, CreatedAt: started,
		ActiveGroupCall: view,
	}
	if !s.ensureRemoteChat(ctx, "remote.test", dto) {
		t.Fatal("chat update was not applied")
	}

	stored, found := s.store.GetActiveGroupCall(ctx, "chat-1")
	if !found {
		t.Fatal("the replica disappeared")
	}
	if !slices.Equal(stored.ParticipantIDs, view.ParticipantIDs) {
		t.Fatalf("participant ids = %v, want %v", stored.ParticipantIDs, view.ParticipantIDs)
	}
	if stored.PeakParticipants != 2 {
		t.Fatalf("peak = %d, want 2", stored.PeakParticipants)
	}
	if events := countRecordedEvents(recorder, eventGroupCallUpdated); events != len(members) {
		t.Fatalf("group_call_updated events = %d, want one per member (%d)", events, len(members))
	}
	for _, event := range recorder.all() {
		if event.Event.Event != eventGroupCallUpdated {
			continue
		}
		storedView, ok := event.Event.Data.(GroupCallView)
		if !ok {
			t.Fatalf("updated event data = %#v", event.Event.Data)
		}
		if storedView.ChatID != "chat-1" || storedView.Room != "chat:chat-1" {
			t.Fatalf("updated event chat/room = %q/%q, want the stored local values",
				storedView.ChatID, storedView.Room)
		}
		if storedView.ParticipantCount != len(view.ParticipantIDs) {
			t.Fatalf("updated event participant count = %d, want %d",
				storedView.ParticipantCount, len(view.ParticipantIDs))
		}
		if !slices.Equal(storedView.ParticipantIDs, view.ParticipantIDs) {
			t.Fatalf("updated event participant ids = %v, want %v",
				storedView.ParticipantIDs, view.ParticipantIDs)
		}
	}
}

// A row the replica can never store must be skipped instead of pinning the
// peer's catch-up cursor forever.
func TestCatchupSkipsPermanentReplicaErrors(t *testing.T) {
	started := time.Now().UTC()
	members := []string{"alice:localhost:8080", "bob:remote.test"}

	t.Run("id conflict", func(t *testing.T) {
		s := newFedTestService(t)
		recorder := &eventRecorder{}
		s.events = recorder
		ctx := context.Background()
		if err := s.store.CreateRemoteChat(ctx, &model.Chat{
			ID: "chat-1", Type: chatTypeGroup, Members: members,
			RemoteServer: "remote.test", CreatedAt: started,
		}); err != nil {
			t.Fatal(err)
		}
		if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
			ID: "call-1", ChatID: "chat-other", Room: "chat:chat-other",
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		}); err != nil {
			t.Fatal(err)
		}

		ok := s.ensureRemoteChat(ctx, "remote.test", &FederatedChatDTO{
			ID: "chat-1", Type: "group", Members: members, CreatedAt: started,
			ActiveGroupCall: &GroupCallView{
				ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
				StartedBy: "bob:remote.test", StartedAt: started,
				Status: model.GroupCallStatusActive,
			},
		})
		if !ok {
			t.Fatal("an id conflict is permanent and must not block the cursor")
		}
		if _, found := s.store.GetActiveGroupCall(ctx, "chat-1"); found {
			t.Fatal("the conflicting call was stored")
		}
		if events := recorder.all(); len(events) != 0 {
			t.Fatalf("events = %+v, want none", events)
		}
	})

	t.Run("empty id rejected before the store", func(t *testing.T) {
		s := newFedTestService(t)
		recorder := &eventRecorder{}
		s.events = recorder
		ctx := context.Background()
		if err := s.store.CreateRemoteChat(ctx, &model.Chat{
			ID: "chat-1", Type: chatTypeGroup, Members: members,
			RemoteServer: "remote.test", CreatedAt: started,
		}); err != nil {
			t.Fatal(err)
		}

		ok := s.ensureRemoteChat(ctx, "remote.test", &FederatedChatDTO{
			ID: "chat-1", Type: "group", Members: members, CreatedAt: started,
			ActiveGroupCall: &GroupCallView{
				ID: "", ChatID: "chat-1", Room: "chat:chat-1",
				StartedBy: "bob:remote.test", StartedAt: started,
				Status: model.GroupCallStatusActive,
			},
		})
		if !ok {
			t.Fatal("an empty call id is rejected by validation and must not block the cursor")
		}
		if _, found := s.store.GetActiveGroupCall(ctx, "chat-1"); found {
			t.Fatal("the invalid call was stored")
		}
		if events := recorder.all(); len(events) != 0 {
			t.Fatalf("events = %+v, want none", events)
		}
	})
}

// The SFU does not promise a participant order, so an order-only change must
// not cause a write or a broadcast on every catch-up tick.
func TestApplyFederatedChatGroupCallIgnoresParticipantOrder(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test", "carol:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chat.ID, Room: "chat:" + chat.ID,
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		PeakParticipants: 2, EndReason: "sentinel",
		ParticipantIDs: []string{"bob:remote.test", "carol:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	view := &GroupCallView{
		ID: "call-1", ChatID: chat.ID, Room: "chat:" + chat.ID,
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, ParticipantCount: 2, PeakParticipants: 2,
		ParticipantIDs: []string{"carol:remote.test", "bob:remote.test"},
	}
	if !s.applyFederatedChatGroupCall(ctx, "remote.test", chat, view) {
		t.Fatal("an order-only change must be a deliberate skip")
	}

	stored, found := s.store.GetGroupCall(ctx, "call-1")
	if !found {
		t.Fatal("the replica disappeared")
	}
	if stored.EndReason != "sentinel" {
		t.Fatalf("end reason = %q, want an untouched sentinel", stored.EndReason)
	}
	if events := countRecordedEvents(recorder, eventGroupCallUpdated); events != 0 {
		t.Fatalf("group_call_updated events = %d, want none", events)
	}
}

// Participant ids changed while the peak stayed the same: the snapshot still
// has to be stored and the members notified.
func TestCatchupAppliesParticipantChangeWithSamePeak(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()
	members := []string{"alice:localhost:8080", "bob:remote.test", "carol:remote.test"}

	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup, Members: members,
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		PeakParticipants: 2, ParticipantIDs: []string{"bob:remote.test", "carol:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	view := &GroupCallView{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, ParticipantCount: 1, PeakParticipants: 2,
		ParticipantIDs: []string{"bob:remote.test"},
	}
	if !s.applyFederatedChatGroupCall(ctx, "remote.test", chatByID(t, s, "chat-1"), view) {
		t.Fatal("a participant change must not be skipped")
	}

	stored, found := s.store.GetActiveGroupCall(ctx, "chat-1")
	if !found {
		t.Fatal("the replica disappeared")
	}
	if !slices.Equal(stored.ParticipantIDs, view.ParticipantIDs) {
		t.Fatalf("participant ids = %v, want %v", stored.ParticipantIDs, view.ParticipantIDs)
	}
	if stored.PeakParticipants != 2 {
		t.Fatalf("peak = %d, want 2", stored.PeakParticipants)
	}
	if events := countRecordedEvents(recorder, eventGroupCallUpdated); events != len(members) {
		t.Fatalf("group_call_updated events = %d, want one per member (%d)", events, len(members))
	}
}

// A replica persists the owner's rekeyBy so a client that missed the live
// event still knows who publishes the next key. A rekeyBy-only change must not
// be swallowed by the snapshot comparison.
func TestCatchupPreservesRekeyBy(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()
	members := []string{"alice:localhost:8080", "bob:remote.test"}

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup, Members: members,
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}

	view := &GroupCallView{
		ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, ParticipantIDs: []string{"bob:remote.test"},
		RekeyBy: "bob:remote.test",
	}
	if !s.applyFederatedChatGroupCall(ctx, "remote.test", chat, view) {
		t.Fatal("catch-up row was not applied")
	}
	stored, ok := s.store.GetActiveGroupCall(ctx, chat.ID)
	if !ok || stored.RekeyBy != "bob:remote.test" {
		t.Fatalf("stored call = %+v, want rekeyBy", stored)
	}

	changed := *view
	changed.RekeyBy = "alice:localhost:8080"
	recorder.events = nil
	if !s.applyFederatedChatGroupCall(ctx, "remote.test", chat, &changed) {
		t.Fatal("rekeyBy-only change was skipped")
	}
	stored, ok = s.store.GetActiveGroupCall(ctx, chat.ID)
	if !ok || stored.RekeyBy != "alice:localhost:8080" {
		t.Fatalf("stored call = %+v, want the updated rekeyBy", stored)
	}

	var updated int
	for _, event := range recorder.all() {
		if event.Event.Event != eventGroupCallUpdated {
			continue
		}
		updated++
		payload, ok := event.Event.Data.(GroupCallView)
		if !ok || payload.RekeyBy != "alice:localhost:8080" {
			t.Fatalf("updated payload = %#v", event.Event.Data)
		}
	}
	if updated == 0 {
		t.Fatal("rekeyBy change was not broadcast")
	}
}

// The peak changed while the participant ids stayed the same: the new peak
// still has to be stored and the members notified.
func TestCatchupAppliesPeakChangeWithSameParticipants(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()
	members := []string{"alice:localhost:8080", "bob:remote.test"}

	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup, Members: members,
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		PeakParticipants: 1, ParticipantIDs: []string{"bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	view := &GroupCallView{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, ParticipantCount: 1, PeakParticipants: 2,
		ParticipantIDs: []string{"bob:remote.test"},
	}
	if !s.applyFederatedChatGroupCall(ctx, "remote.test", chatByID(t, s, "chat-1"), view) {
		t.Fatal("a peak change must not be skipped")
	}

	stored, found := s.store.GetActiveGroupCall(ctx, "chat-1")
	if !found {
		t.Fatal("the replica disappeared")
	}
	if stored.PeakParticipants != 2 {
		t.Fatalf("peak = %d, want 2", stored.PeakParticipants)
	}
	if !slices.Equal(stored.ParticipantIDs, view.ParticipantIDs) {
		t.Fatalf("participant ids = %v, want %v", stored.ParticipantIDs, view.ParticipantIDs)
	}
	if events := countRecordedEvents(recorder, eventGroupCallUpdated); events != len(members) {
		t.Fatalf("group_call_updated events = %d, want one per member (%d)", events, len(members))
	}
}

func TestFederatedChatsCarriesOwnerRekeyBy(t *testing.T) {
	s, admin, alice, bob, chatID := newGroupCallService(t)
	ctx := context.Background()
	now := time.Now().UTC()
	admin.rooms[liveKitRoom(chatID)] = []calls.LiveKitParticipant{
		{Identity: bob.ID, JoinedAt: now.Add(-time.Minute)},
		{Identity: alice.ID, JoinedAt: now},
	}

	join, err := s.JoinGroupCall(ctx, alice.ID, chatID)
	if err != nil {
		t.Fatal(err)
	}
	if join.Call.RekeyBy != bob.ID {
		t.Fatalf("join rekeyBy = %q, want %q", join.Call.RekeyBy, bob.ID)
	}
	stored, ok := s.store.GetActiveGroupCall(ctx, chatID)
	if !ok || stored.RekeyBy != bob.ID {
		t.Fatalf("stored call = %+v, want rekeyBy %q", stored, bob.ID)
	}

	chats, err := s.federatedChats(ctx, []string{chatID})
	if err != nil {
		t.Fatal(err)
	}
	if len(chats) != 1 || chats[0].ActiveGroupCall == nil {
		t.Fatalf("chats = %+v, want an active call", chats)
	}
	if chats[0].ActiveGroupCall.RekeyBy != bob.ID {
		t.Fatalf("federated rekeyBy = %q, want %q", chats[0].ActiveGroupCall.RekeyBy, bob.ID)
	}
}

func chatByID(t *testing.T, svc *Service, chatID string) *model.Chat {
	t.Helper()

	chat, ok := svc.store.GetChat(context.Background(), chatID)
	if !ok {
		t.Fatalf("chat %s is missing", chatID)
	}

	return chat
}

// The owner's new call replaces the replica's active one: members must see the
// old call end before the new one starts.
func TestCatchupReplacingCallBroadcastsEndedThenUpdated(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Minute)
	members := []string{"alice:localhost:8080", "bob:remote.test"}

	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup, Members: members,
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-old", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	replacement := &FederatedChatDTO{
		ID: "chat-1", Type: "group", Members: members, CreatedAt: started,
		ActiveGroupCall: &GroupCallView{
			ID: "call-new", ChatID: "chat-1",
			StartedBy: "bob:remote.test", StartedAt: started.Add(time.Second),
			Status: model.GroupCallStatusActive, ParticipantIDs: []string{"bob:remote.test"},
		},
	}
	if !s.ensureRemoteChat(ctx, "remote.test", replacement) {
		t.Fatal("chat update was not applied")
	}

	old, found := s.store.GetGroupCall(ctx, "call-old")
	if !found || old.Status != model.GroupCallStatusEnded || old.EndReason != "replaced" {
		t.Fatalf("old call = %+v, found = %v", old, found)
	}
	active, found := s.store.GetActiveGroupCall(ctx, "chat-1")
	if !found || active.ID != "call-new" {
		t.Fatalf("active = %+v, found = %v", active, found)
	}

	if events := countRecordedEvents(recorder, eventGroupCallEnded); events != len(members) {
		t.Fatalf("group_call_ended events = %d, want one per member (%d)", events, len(members))
	}
	if events := countRecordedEvents(recorder, eventGroupCallUpdated); events != len(members) {
		t.Fatalf("group_call_updated events = %d, want one per member (%d)", events, len(members))
	}
	firstEnded, firstUpdated := -1, -1
	for idx, event := range recorder.all() {
		if event.Event.Event == eventGroupCallEnded {
			if firstEnded < 0 {
				firstEnded = idx
			}
			endedView, ok := event.Event.Data.(GroupCallView)
			if !ok || endedView.ID != "call-old" ||
				endedView.Status != model.GroupCallStatusEnded ||
				endedView.EndReason != "replaced" || endedView.EndedAt == nil {

				t.Fatalf("replaced call event = %#v", event.Event.Data)
			}
		}
		if event.Event.Event == eventGroupCallUpdated && firstUpdated < 0 {
			firstUpdated = idx
		}
	}
	if firstEnded < 0 || firstUpdated < 0 || firstEnded > firstUpdated {
		t.Fatalf("ended index = %d, updated index = %d, want ended first", firstEnded, firstUpdated)
	}
}

// A transient store failure must leave the delta retryable.
func TestApplyFederatedChatGroupCallReportsTransientStoreError(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	started := time.Now().UTC()
	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}

	sqlDB, err := s.store.DB().DB()
	if err != nil {
		t.Fatal(err)
	}
	if err := sqlDB.Close(); err != nil {
		t.Fatal(err)
	}

	view := &GroupCallView{
		ID: "call-1", ChatID: chat.ID,
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, ParticipantIDs: []string{"bob:remote.test"},
	}
	if s.applyFederatedChatGroupCall(ctx, "remote.test", chat, view) {
		t.Fatal("a transient store error must ask the catch-up to retry")
	}
}

// The wire snapshot must be rejected before it can create a local row.
func TestApplyFederatedChatGroupCallRejectsInvalidView(t *testing.T) {
	started := time.Now().UTC()
	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	cases := map[string]*GroupCallView{
		"empty id": {
			StartedBy: "bob:remote.test", StartedAt: started, Status: model.GroupCallStatusActive,
		},
		"zero start": {
			ID: "call-1", StartedBy: "bob:remote.test", Status: model.GroupCallStatusActive,
		},
		"chat id mismatch": {
			ID: "call-1", ChatID: "chat-other", StartedBy: "bob:remote.test",
			StartedAt: started, Status: model.GroupCallStatusActive,
		},
		"starter not a member": {
			ID: "call-1", ChatID: "chat-1", StartedBy: "carol:remote.test",
			StartedAt: started, Status: model.GroupCallStatusActive,
		},
		"empty starter": {
			ID: "call-1", ChatID: "chat-1", StartedAt: started,
			Status: model.GroupCallStatusActive,
		},
	}

	for name, view := range cases {
		t.Run(name, func(t *testing.T) {
			s := newFedTestService(t)
			recorder := &eventRecorder{}
			s.events = recorder

			if !s.applyFederatedChatGroupCall(context.Background(), "remote.test", chat, view) {
				t.Fatal("an invalid view is a permanent skip, not a retry")
			}
			if _, found := s.store.GetActiveGroupCall(context.Background(), chat.ID); found {
				t.Fatal("the invalid call was stored")
			}
			if events := recorder.all(); len(events) != 0 {
				t.Fatalf("events = %+v, want none", events)
			}
		})
	}
}

// The local chat id and room are authoritative: a peer cannot point the
// replica at another room.
func TestApplyFederatedChatGroupCallUsesLocalChatIdentity(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}

	view := &GroupCallView{
		ID: "call-1", Room: "chat:somewhere-else",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, ParticipantIDs: []string{"bob:remote.test"},
	}
	if !s.applyFederatedChatGroupCall(ctx, "remote.test", chat, view) {
		t.Fatal("the view was not applied")
	}

	stored, found := s.store.GetActiveGroupCall(ctx, chat.ID)
	if !found {
		t.Fatal("the replica is missing")
	}
	if stored.ChatID != chat.ID || stored.Room != liveKitRoom(chat.ID) {
		t.Fatalf("stored chat/room = %q/%q, want %q/%q",
			stored.ChatID, stored.Room, chat.ID, liveKitRoom(chat.ID))
	}
}

// Catch-up only reconciles rows: it must not query the local SFU, which would
// be both wrong (the room lives on the owner) and slow.
func TestCatchupDoesNotCallLocalSFU(t *testing.T) {
	s := newFedTestService(t)
	s.cfg.LiveKit.Enabled = true
	counter := &sfuCallCounter{}
	s.SetLiveKitAdmin(counter)
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Minute)
	members := []string{"alice:localhost:8080", "bob:remote.test"}

	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup, Members: members,
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	update := &FederatedChatDTO{
		ID: "chat-1", Type: "group", Members: members, CreatedAt: started,
		ActiveGroupCall: &GroupCallView{
			ID: "call-1", ChatID: "chat-1",
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive, PeakParticipants: 1,
			ParticipantIDs: []string{"bob:remote.test", "carol:remote.test"},
		},
	}
	if !s.ensureRemoteChat(ctx, "remote.test", update) {
		t.Fatal("chat update was not applied")
	}
	removal := &FederatedChatDTO{
		ID: "chat-1", Type: "group", Members: members, CreatedAt: started,
	}
	if !s.ensureRemoteChat(ctx, "remote.test", removal) {
		t.Fatal("chat update was not applied")
	}

	if counter.participantCalls != 0 || counter.roomExistsCalls != 0 ||
		counter.removeParticipantCalls != 0 || counter.closeRoomCalls != 0 {

		t.Fatalf("SFU calls = participants %d, room exists %d, remove %d, close %d, want none",
			counter.participantCalls, counter.roomExistsCalls,
			counter.removeParticipantCalls, counter.closeRoomCalls)
	}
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

// A store failure while building the chat list must fail the whole sync: a
// response without activeGroupCall makes peers believe the call ended.
func TestSyncFederatedPropagatesChatListError(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, ""); err != nil {
		t.Fatal(err)
	}

	baseline, err := s.SyncFederated(ctx, "remote.test", time.Now().UTC().Add(-time.Hour), "", 10)
	if err != nil {
		t.Fatalf("baseline sync failed: %v", err)
	}
	if len(baseline.Chats) != 1 {
		t.Fatalf("baseline chats = %+v, want the local group", baseline.Chats)
	}

	if err := s.store.DB().Exec("DROP TABLE group_calls").Error; err != nil {
		t.Fatal(err)
	}

	_, err = s.SyncFederated(ctx, "remote.test", time.Now().UTC().Add(-time.Hour), "", 10)
	if err == nil {
		t.Fatal("SyncFederated must propagate the federatedChats error")
	}
	if !strings.Contains(err.Error(), "group_calls") {
		t.Fatalf("error = %v, want the group_calls store failure", err)
	}
}

// The caller must see membership changes made during the sync, otherwise the
// starter and membership checks read a stale chat.
func TestChatAfterMemberSyncReloadsMembers(t *testing.T) {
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
	if err := s.store.ReplaceChatMembers(ctx, chat.ID, []string{"alice:localhost:8080"}); err != nil {
		t.Fatal(err)
	}

	reloaded := s.chatAfterMemberSync(ctx, chat)
	if !slices.Equal(reloaded.Members, []string{"alice:localhost:8080"}) {
		t.Fatalf("members = %v, want the reloaded list", reloaded.Members)
	}

	missing := &model.Chat{ID: "missing", Members: []string{"carol:remote.test"}}
	if got := s.chatAfterMemberSync(ctx, missing); got != missing {
		t.Fatal("a store miss must keep the passed chat")
	}
}

// announceRemoteChat is the post-create path: it must always publish the new
// chat, even when applying its call replica failed.
func TestAnnounceRemoteChatSendsCreated(t *testing.T) {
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

	s.announceRemoteChat(ctx, chat)

	events := recorder.all()
	if len(events) != len(chat.Members) {
		t.Fatalf("events = %d, want one per member (%d)", len(events), len(chat.Members))
	}
	for _, event := range events {
		if event.Event.Event != eventChatCreated {
			t.Fatalf("event = %q, want %q", event.Event.Event, eventChatCreated)
		}
		view, ok := event.Event.Data.(ChatView)
		if !ok || view.ID != chat.ID {
			t.Fatalf("chat_created data = %#v", event.Event.Data)
		}
	}
}

// Removing the starter from the chat must not freeze the live replica: the
// owner still reports the same call. A brand-new call from a non-member is
// still rejected.
func TestCatchupKeepsExistingCallAfterStarterLeaves(t *testing.T) {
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
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		PeakParticipants: 1, ParticipantIDs: []string{"bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	// bob left the chat, but the owner keeps reporting the same call.
	afterLeave := &FederatedChatDTO{
		ID: "chat-1", Type: "group", Members: []string{"alice:localhost:8080"},
		CreatedAt: started,
		ActiveGroupCall: &GroupCallView{
			ID: "call-1", ChatID: "chat-1",
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive, PeakParticipants: 1,
			ParticipantIDs: []string{"bob:remote.test", "carol:remote.test"},
		},
	}
	if !s.ensureRemoteChat(ctx, "remote.test", afterLeave) {
		t.Fatal("the existing call update was not applied")
	}
	active, found := s.store.GetActiveGroupCall(ctx, "chat-1")
	if !found || active.ID != "call-1" {
		t.Fatalf("active = %+v, found = %v", active, found)
	}
	if !slices.Equal(active.ParticipantIDs, []string{"bob:remote.test", "carol:remote.test"}) {
		t.Fatalf("participant ids = %v", active.ParticipantIDs)
	}

	// A different call from the removed starter is not trusted.
	newCall := &FederatedChatDTO{
		ID: "chat-1", Type: "group", Members: []string{"alice:localhost:8080"},
		CreatedAt: started,
		ActiveGroupCall: &GroupCallView{
			ID: "call-2", ChatID: "chat-1",
			StartedBy: "bob:remote.test", StartedAt: started.Add(time.Second),
			Status: model.GroupCallStatusActive, ParticipantIDs: []string{"bob:remote.test"},
		},
	}
	updatedBefore := countRecordedEvents(recorder, eventGroupCallUpdated)
	if !s.ensureRemoteChat(ctx, "remote.test", newCall) {
		t.Fatal("a rejected new call is a permanent skip")
	}
	active, found = s.store.GetActiveGroupCall(ctx, "chat-1")
	if !found || active.ID != "call-1" {
		t.Fatalf("active = %+v, found = %v, want the original call", active, found)
	}
	if got := countRecordedEvents(recorder, eventGroupCallUpdated); got != updatedBefore {
		t.Fatalf("group_call_updated events = %d, want no broadcast for a rejected call (%d)",
			got, updatedBefore)
	}
}

// A failed membership sync means the local member list is still stale. The
// call snapshot must not be validated against it: the row is retried instead.
func TestCatchupDoesNotApplyCallWhenMembershipSyncFails(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.store.DB().Exec(
		`CREATE TRIGGER block_member_delete BEFORE DELETE ON chat_members
		 BEGIN SELECT RAISE(ABORT, 'blocked'); END;`,
	).Error; err != nil {
		t.Fatal(err)
	}

	dto := &FederatedChatDTO{
		ID: "chat-1", Type: "group", Members: []string{"alice:localhost:8080"},
		CreatedAt: started,
		ActiveGroupCall: &GroupCallView{
			ID: "call-new", ChatID: "chat-1",
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive, ParticipantIDs: []string{"bob:remote.test"},
		},
	}
	if s.ensureRemoteChat(ctx, "remote.test", dto) {
		t.Fatal("a failed membership sync must ask the catch-up to retry")
	}
	if _, found := s.store.GetActiveGroupCall(ctx, "chat-1"); found {
		t.Fatal("the call was applied against stale membership")
	}
}

// The DTO may both change membership and introduce a call in one delta. The
// validation must read the reloaded members, not the pre-sync snapshot.
func TestCatchupReloadsMembersBeforeValidatingNewCall(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}

	dto := &FederatedChatDTO{
		ID: "chat-1", Type: "group", Members: []string{"alice:localhost:8080"},
		CreatedAt: started,
		ActiveGroupCall: &GroupCallView{
			ID: "call-new", ChatID: "chat-1",
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive, ParticipantIDs: []string{"bob:remote.test"},
		},
	}
	if !s.ensureRemoteChat(ctx, "remote.test", dto) {
		t.Fatal("a rejected call is a permanent skip, not a retry")
	}
	if _, found := s.store.GetActiveGroupCall(ctx, "chat-1"); found {
		t.Fatal("the call was accepted against the pre-sync membership")
	}
	chat, ok := s.store.GetChat(ctx, "chat-1")
	if !ok || !slices.Equal(chat.Members, []string{"alice:localhost:8080"}) {
		t.Fatalf("chat members = %+v, want bob removed", chat)
	}
}

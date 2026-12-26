package service

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"fast_chat/model"
)

// The owner's new call replaces the replica's active one: members must see the
// old call end before the new one starts.
func TestCatchupReplacingCallBroadcastsEndedThenUpdated(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Minute)
	members := []string{"alice:localhost:8080", "bob:remote.test"}

	if err := s.repos.Chats.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup, Members: members,
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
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

	old, found := s.repos.GroupCalls.GetGroupCall(ctx, "call-old")
	if !found || old.Status != model.GroupCallStatusEnded || old.EndReason != "replaced" {
		t.Fatalf("old call = %+v, found = %v", old, found)
	}
	active, found := s.repos.GroupCalls.GetActiveGroupCall(ctx, "chat-1")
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

	sqlDB, err := s.testDB().DB()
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
			if _, found := s.repos.GroupCalls.GetActiveGroupCall(context.Background(), chat.ID); found {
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
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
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

	stored, found := s.repos.GroupCalls.GetActiveGroupCall(ctx, chat.ID)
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

	if err := s.repos.Chats.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup, Members: members,
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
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

// A store failure while building the chat list must fail the whole sync: a
// response without activeGroupCall makes peers believe the call ended.
func TestSyncFederatedPropagatesChatListError(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.repos.Chats.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, ""); err != nil {
		t.Fatal(err)
	}

	baseline, err := s.SyncFederated(ctx, "remote.test", time.Now().UTC().Add(-time.Hour), "", 10)
	if err != nil {
		t.Fatalf("baseline sync failed: %v", err)
	}
	if len(baseline.Chats) != 1 {
		t.Fatalf("baseline chats = %+v, want the local group", baseline.Chats)
	}

	if err := s.testDB().Exec("DROP TABLE group_calls").Error; err != nil {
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
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Chats.ReplaceChatMembers(ctx, chat.ID, []string{"alice:localhost:8080"}); err != nil {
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
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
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

// Removing the starter from the chat must not freeze the live replica: the
// owner still reports the same call. A brand-new call from a non-member is
// still rejected.
func TestCatchupKeepsExistingCallAfterStarterLeaves(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.repos.Chats.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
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
	active, found := s.repos.GroupCalls.GetActiveGroupCall(ctx, "chat-1")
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
	active, found = s.repos.GroupCalls.GetActiveGroupCall(ctx, "chat-1")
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

// A failed membership sync means the local member list is still stale. The
// call snapshot must not be validated against it: the row is retried instead.
func TestCatchupDoesNotApplyCallWhenMembershipSyncFails(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.repos.Chats.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.testDB().Exec(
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
	if _, found := s.repos.GroupCalls.GetActiveGroupCall(ctx, "chat-1"); found {
		t.Fatal("the call was applied against stale membership")
	}
}

// The DTO may both change membership and introduce a call in one delta. The
// validation must read the reloaded members, not the pre-sync snapshot.

// The DTO may both change membership and introduce a call in one delta. The
// validation must read the reloaded members, not the pre-sync snapshot.
func TestCatchupReloadsMembersBeforeValidatingNewCall(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.repos.Chats.CreateRemoteChat(ctx, &model.Chat{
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
	if _, found := s.repos.GroupCalls.GetActiveGroupCall(ctx, "chat-1"); found {
		t.Fatal("the call was accepted against the pre-sync membership")
	}
	chat, ok := s.repos.Chats.GetChat(ctx, "chat-1")
	if !ok || !slices.Equal(chat.Members, []string{"alice:localhost:8080"}) {
		t.Fatalf("chat members = %+v, want bob removed", chat)
	}
}

// A store failure while listing the shared chats must fail the peer's sync
// instead of answering an empty delta: the peer's catch-up saves the cursor
// from the answer, so an empty one would skip every change in between.
func TestSyncFederatedReportsChatLookupFailure(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	if err := s.testDB().Exec("ALTER TABLE chat_members RENAME TO chat_members_gone").Error; err != nil {
		t.Fatal(err)
	}

	if _, err := s.SyncFederated(ctx, "remote.test", time.Now().UTC().Add(-time.Hour), "", 10); err == nil {
		t.Fatal("SyncFederated answered a delta although the chat lookup failed")
	}
}

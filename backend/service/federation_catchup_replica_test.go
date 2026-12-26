package service

import (
	"context"
	"slices"
	"testing"
	"time"

	"fast_chat/calls"
	"fast_chat/model"
)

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
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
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

	if _, found := s.repos.GroupCalls.GetActiveGroupCall(ctx, chat.ID); found {
		t.Fatal("a peer that does not own the chat stored a call")
	}
	if events := len(recorder.all()); events != 0 {
		t.Fatalf("events = %d, want none", events)
	}
}

// An identical snapshot must not be rewritten: EndReason is outside the
// compared snapshot, so a write would clear the sentinel.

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
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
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

	stored, found := s.repos.GroupCalls.GetGroupCall(ctx, "call-1")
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

// The owner reporting no active call ends the replica once. Every later
// catch-up must be a no-op so the members do not receive repeated endings.
func TestCatchupEndsReplicaCallOnce(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()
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

	dto := &FederatedChatDTO{ID: "chat-1", Type: "group", Members: members, CreatedAt: started}
	if !s.ensureRemoteChat(ctx, "remote.test", dto) {
		t.Fatal("chat update was not applied")
	}
	if _, found := s.repos.GroupCalls.GetActiveGroupCall(ctx, "chat-1"); found {
		t.Fatal("replica call is still active")
	}
	ended, found := s.repos.GroupCalls.GetGroupCall(ctx, "call-1")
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

	if !s.applyFederatedDelta(ctx, "remote.test", &SyncFederatedResponse{
		ServerNow: snapshotAt,
		Chats: []FederatedChatDTO{{
			ID: "chat-1", Type: "group", Members: members, CreatedAt: started,
		}},
	}) {

		t.Fatal("chat update was not applied")
	}

	if active, found := s.repos.GroupCalls.GetActiveGroupCall(ctx, "chat-1"); !found || active.ID != "call-1" {
		t.Fatalf("replica call = %+v, found = %v; want it left active", active, found)
	}
	if events := countRecordedEvents(recorder, eventGroupCallEnded); events != 0 {
		t.Fatalf("group_call_ended events = %d, want none", events)
	}
}

// A replica that started before the snapshot and is absent from it is stale:
// the owner is authoritative and the local call must end.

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

	if !s.applyFederatedDelta(ctx, "remote.test", &SyncFederatedResponse{
		ServerNow: snapshotAt,
		Chats: []FederatedChatDTO{{
			ID: "chat-1", Type: "group", Members: members, CreatedAt: started,
		}},
	}) {

		t.Fatal("chat update was not applied")
	}

	if _, found := s.repos.GroupCalls.GetActiveGroupCall(ctx, "chat-1"); found {
		t.Fatal("stale replica call is still active")
	}
	ended, found := s.repos.GroupCalls.GetGroupCall(ctx, "call-1")
	if !found || ended.Status != model.GroupCallStatusEnded || ended.EndReason != "replica_stale" {
		t.Fatalf("ended call = %+v, found = %v", ended, found)
	}
	if events := countRecordedEvents(recorder, eventGroupCallEnded); events != len(members) {
		t.Fatalf("group_call_ended events = %d, want one per member", events)
	}
}

// Comparing only the call id would leave the snapshot unchanged and skip the
// update the owner reported.

// Comparing only the call id would leave the snapshot unchanged and skip the
// update the owner reported.
func TestCatchupAppliesChangedSnapshot(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()
	members := []string{"alice:localhost:8080", "bob:remote.test", "carol:remote.test"}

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

	stored, found := s.repos.GroupCalls.GetActiveGroupCall(ctx, "chat-1")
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
		if err := s.repos.Chats.CreateRemoteChat(ctx, &model.Chat{
			ID: "chat-1", Type: chatTypeGroup, Members: members,
			RemoteServer: "remote.test", CreatedAt: started,
		}); err != nil {
			t.Fatal(err)
		}
		if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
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
		if _, found := s.repos.GroupCalls.GetActiveGroupCall(ctx, "chat-1"); found {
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
		if err := s.repos.Chats.CreateRemoteChat(ctx, &model.Chat{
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
		if _, found := s.repos.GroupCalls.GetActiveGroupCall(ctx, "chat-1"); found {
			t.Fatal("the invalid call was stored")
		}
		if events := recorder.all(); len(events) != 0 {
			t.Fatalf("events = %+v, want none", events)
		}
	})
}

// The SFU does not promise a participant order, so an order-only change must
// not cause a write or a broadcast on every catch-up tick.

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
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.GroupCalls.UpsertFederatedGroupCall(ctx, &model.GroupCall{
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

	stored, found := s.repos.GroupCalls.GetGroupCall(ctx, "call-1")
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

// Participant ids changed while the peak stayed the same: the snapshot still
// has to be stored and the members notified.
func TestCatchupAppliesParticipantChangeWithSamePeak(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()
	members := []string{"alice:localhost:8080", "bob:remote.test", "carol:remote.test"}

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

	stored, found := s.repos.GroupCalls.GetActiveGroupCall(ctx, "chat-1")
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
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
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
	stored, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chat.ID)
	if !ok || stored.RekeyBy != "bob:remote.test" {
		t.Fatalf("stored call = %+v, want rekeyBy", stored)
	}

	changed := *view
	changed.RekeyBy = "alice:localhost:8080"
	recorder.events = nil
	if !s.applyFederatedChatGroupCall(ctx, "remote.test", chat, &changed) {
		t.Fatal("rekeyBy-only change was skipped")
	}
	stored, ok = s.repos.GroupCalls.GetActiveGroupCall(ctx, chat.ID)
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

// The peak changed while the participant ids stayed the same: the new peak
// still has to be stored and the members notified.
func TestCatchupAppliesPeakChangeWithSameParticipants(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC()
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

	stored, found := s.repos.GroupCalls.GetActiveGroupCall(ctx, "chat-1")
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
	stored, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID)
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

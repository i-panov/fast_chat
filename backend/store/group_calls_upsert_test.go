package store

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"fast_chat/model"
)

func TestUpsertFederatedGroupCallReplacesActiveReplica(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Minute)

	first := &model.GroupCall{
		ID: "call-1", ChatID: "chat-replica", Room: "chat:chat-replica",
		StartedBy: "alice:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"alice:remote.test"},
	}
	if err := s.UpsertFederatedGroupCall(ctx, first); err != nil {
		t.Fatal(err)
	}

	second := &model.GroupCall{
		ID: "call-2", ChatID: "chat-replica", Room: "chat:chat-replica",
		StartedBy: "bob:remote.test", StartedAt: started.Add(time.Second),
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"bob:remote.test"},
	}
	if err := s.UpsertFederatedGroupCall(ctx, second); err != nil {
		t.Fatal(err)
	}

	active, ok := s.GetActiveGroupCall(ctx, "chat-replica")
	if !ok || active.ID != "call-2" {
		t.Fatalf("active = %+v, want call-2", active)
	}
	old, ok := s.GetGroupCall(ctx, "call-1")
	if !ok || old.Status != model.GroupCallStatusEnded || old.EndReason != "replaced" {
		t.Fatalf("old = %+v", old)
	}
	if !slices.Equal(active.ParticipantIDs, []string{"bob:remote.test"}) {
		t.Fatalf("participant ids = %v", active.ParticipantIDs)
	}
}

func TestMarkGroupCallStartAnnouncedTransition(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	if err := s.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-replica", Room: "chat:chat-replica",
		StartedBy: "bob:remote.test", StartedAt: time.Now().UTC(),
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	announced, err := s.MarkGroupCallStartAnnounced(ctx, "call-1")
	if err != nil || !announced {
		t.Fatalf("first mark = %v, %v; want true", announced, err)
	}
	announced, err = s.MarkGroupCallStartAnnounced(ctx, "call-1")
	if err != nil || announced {
		t.Fatalf("second mark = %v, %v; want false", announced, err)
	}
	stored, ok := s.GetGroupCall(ctx, "call-1")
	if !ok || !stored.StartAnnounced {
		t.Fatalf("stored = %+v, want start_announced", stored)
	}
}

func TestUpsertFederatedGroupCallPreservesStartAnnounced(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-replica", Room: "chat:chat-replica",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.MarkGroupCallStartAnnounced(ctx, "call-1"); err != nil {
		t.Fatal(err)
	}

	// A later snapshot carries the zero value; the stored flag must survive.
	if err := s.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-replica", Room: "chat:chat-replica",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"bob:remote.test", "alice:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	stored, ok := s.GetGroupCall(ctx, "call-1")
	if !ok || !stored.StartAnnounced {
		t.Fatalf("stored = %+v, want the announcement flag preserved", stored)
	}
}

func TestUpsertFederatedGroupCallRejectsStaleActive(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-new", ChatID: "chat-replica", Room: "chat:chat-replica",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	err := s.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-old", ChatID: "chat-replica", Room: "chat:chat-replica",
		StartedBy: "alice:remote.test", StartedAt: started.Add(-time.Minute),
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	})
	if !errors.Is(err, ErrGroupCallStale) {
		t.Fatalf("error = %v, want ErrGroupCallStale", err)
	}

	active, ok := s.GetActiveGroupCall(ctx, "chat-replica")
	if !ok || active.ID != "call-new" {
		t.Fatalf("active = %+v, want call-new", active)
	}
	if _, ok := s.GetGroupCall(ctx, "call-old"); ok {
		t.Fatal("a stale active call was stored")
	}
}

func TestUpsertFederatedGroupCallEndedDoesNotEndActive(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-active", ChatID: "chat-replica", Room: "chat:chat-replica",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	endedAt := started.Add(-time.Minute)
	if err := s.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-ended", ChatID: "chat-replica", Room: "chat:chat-replica",
		StartedBy: "alice:remote.test", StartedAt: endedAt.Add(-time.Minute),
		EndedAt: &endedAt, Status: model.GroupCallStatusEnded, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	active, ok := s.GetActiveGroupCall(ctx, "chat-replica")
	if !ok || active.ID != "call-active" {
		t.Fatalf("active = %+v, want call-active", active)
	}
	ended, ok := s.GetGroupCall(ctx, "call-ended")
	if !ok || ended.Status != model.GroupCallStatusEnded {
		t.Fatalf("ended = %+v", ended)
	}
}

func TestUpsertFederatedGroupCallClampsReplacedEndTime(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	started := time.Now().UTC().Add(time.Hour)

	if err := s.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-replica", Room: "chat:chat-replica",
		StartedBy: "alice:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-2", ChatID: "chat-replica", Room: "chat:chat-replica",
		StartedBy: "bob:remote.test", StartedAt: started.Add(time.Minute),
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	old, ok := s.GetGroupCall(ctx, "call-1")
	if !ok || old.EndedAt == nil {
		t.Fatalf("old = %+v", old)
	}
	if old.EndedAt.Before(old.StartedAt) {
		t.Fatalf("endedAt = %v, before startedAt = %v", old.EndedAt, old.StartedAt)
	}
	if !old.EndedAt.Equal(old.StartedAt) {
		t.Fatalf("endedAt = %v, want clamped to %v", old.EndedAt, old.StartedAt)
	}
}

func TestUpsertFederatedGroupCallRefreshesReplica(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	started := time.Now().UTC()

	call := &model.GroupCall{
		ID: "call-1", ChatID: "chat-replica", Room: "chat:chat-replica",
		StartedBy: "alice:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"alice:remote.test"},
	}
	if err := s.UpsertFederatedGroupCall(ctx, call); err != nil {
		t.Fatal(err)
	}

	call.ParticipantIDs = []string{"alice:remote.test", "bob:remote.test"}
	call.PeakParticipants = 2
	if err := s.UpsertFederatedGroupCall(ctx, call); err != nil {
		t.Fatal(err)
	}

	stored, ok := s.GetActiveGroupCall(ctx, "chat-replica")
	if !ok {
		t.Fatal("replica disappeared")
	}
	if !slices.Equal(stored.ParticipantIDs, call.ParticipantIDs) {
		t.Fatalf("participant ids = %v", stored.ParticipantIDs)
	}
	if stored.PeakParticipants != 2 || stored.OwnerServer != "remote.test" {
		t.Fatalf("stored = %+v", stored)
	}

	var count int64
	if err := s.DB().Model(&model.GroupCall{}).Where("chat_id = ?", "chat-replica").Count(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("rows = %d, want a single replica", count)
	}
}

func TestUpsertFederatedGroupCallRejectsCrossChatID(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-a", Room: "chat:chat-a",
		StartedBy: "alice:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}
	err := s.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-b", Room: "chat:chat-b",
		StartedBy: "alice:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	})
	if !errors.Is(err, ErrGroupCallIDConflict) {
		t.Fatalf("error = %v, want ErrGroupCallIDConflict", err)
	}

	stored, ok := s.GetGroupCall(ctx, "call-1")
	if !ok || stored.ChatID != "chat-a" {
		t.Fatalf("call = %+v, want it to stay in chat-a", stored)
	}
}

func TestUpsertFederatedGroupCallRejectsMissingFields(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	base := func() *model.GroupCall {
		return &model.GroupCall{
			ID: "call-1", ChatID: "chat-replica", Room: "chat:chat-replica",
			StartedBy: "alice:remote.test", StartedAt: time.Now().UTC(),
			Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		}
	}

	tests := map[string]func(*model.GroupCall){
		"id":           func(c *model.GroupCall) { c.ID = "" },
		"chat id":      func(c *model.GroupCall) { c.ChatID = "" },
		"owner server": func(c *model.GroupCall) { c.OwnerServer = "" },
	}
	for name, mutate := range tests {
		t.Run(name, func(t *testing.T) {
			call := base()
			mutate(call)
			if err := s.UpsertFederatedGroupCall(ctx, call); !errors.Is(err, ErrGroupCallInvalidReplica) {
				t.Fatalf("error = %v, want ErrGroupCallInvalidReplica", err)
			}
		})
	}
}

func TestUpsertFederatedGroupCallRejectsUnknownStatus(t *testing.T) {
	tests := map[string]string{
		"empty":   "",
		"unknown": "pending",
	}
	for name, status := range tests {
		t.Run(name, func(t *testing.T) {
			s := newTestStore(t)
			err := s.UpsertFederatedGroupCall(context.Background(), &model.GroupCall{
				ID: "call-1", ChatID: "chat-replica", Room: "chat:chat-replica",
				StartedBy: "alice:remote.test", StartedAt: time.Now().UTC(),
				Status: status, OwnerServer: "remote.test",
			})
			if !errors.Is(err, ErrGroupCallInvalidReplica) {
				t.Fatalf("error = %v, want ErrGroupCallInvalidReplica", err)
			}
		})
	}
}

func TestUpdateGroupCallParticipantsAndCardUpsert(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	started := time.Now().UTC()

	call := &model.GroupCall{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: testAlice, StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}
	if err := s.UpsertFederatedGroupCall(ctx, call); err != nil {
		t.Fatal(err)
	}
	if err := s.UpdateGroupCallParticipants(ctx, "call-1", []string{testAlice, testBob}, 2); err != nil {
		t.Fatal(err)
	}

	stored, ok := s.GetGroupCall(ctx, "call-1")
	if !ok || !slices.Equal(stored.ParticipantIDs, []string{testAlice, testBob}) {
		t.Fatalf("stored = %+v", stored)
	}
	if stored.PeakParticipants != 2 {
		t.Fatalf("peak = %d, want 2", stored.PeakParticipants)
	}

	card := &model.Message{
		ID: "card-1", ChatID: "chat-1", FromID: testAlice, FromNick: "alice",
		Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
	}
	inserted, err := s.UpsertGroupCallCard(ctx, card)
	if err != nil || !inserted {
		t.Fatalf("first insert = %v, %v", inserted, err)
	}
	inserted, err = s.UpsertGroupCallCard(ctx, card)
	if err != nil || inserted {
		t.Fatalf("second insert = %v, %v", inserted, err)
	}
}

func TestUpdateGroupCallParticipantsKeepsPeak(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: testAlice, StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.UpdateGroupCallParticipants(ctx, "call-1", []string{testAlice}, 5); err != nil {
		t.Fatal(err)
	}
	if err := s.UpdateGroupCallParticipants(ctx, "call-1", []string{testBob}, 2); err != nil {
		t.Fatal(err)
	}

	stored, ok := s.GetGroupCall(ctx, "call-1")
	if !ok || !slices.Equal(stored.ParticipantIDs, []string{testBob}) {
		t.Fatalf("stored = %+v", stored)
	}
	if stored.PeakParticipants != 5 {
		t.Fatalf("peak = %d, want 5", stored.PeakParticipants)
	}
}

func TestMergeGroupCallParticipantsUnionsSnapshot(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: testAlice, StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.UpdateGroupCallParticipants(ctx, "call-1", []string{testAlice}, 1); err != nil {
		t.Fatal(err)
	}
	if err := s.MergeGroupCallParticipants(ctx, "call-1", []string{testBob, testAlice}, 1); err != nil {
		t.Fatal(err)
	}

	stored, ok := s.GetGroupCall(ctx, "call-1")
	if !ok || !slices.Equal(stored.ParticipantIDs, []string{testAlice, testBob}) {
		t.Fatalf("stored = %+v", stored)
	}
	if stored.PeakParticipants != 2 {
		t.Fatalf("peak = %d, want 2", stored.PeakParticipants)
	}
}

func TestUpdateGroupCallParticipantsRequiresActiveCall(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: testAlice, StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}
	if _, ok := s.EndGroupCall(ctx, "call-1", "test", started); !ok {
		t.Fatal("call was not ended")
	}

	if err := s.UpdateGroupCallParticipants(ctx, "call-1", []string{testAlice}, 1); !errors.Is(err, ErrGroupCallNotActive) {
		t.Fatalf("error = %v, want ErrGroupCallNotActive", err)
	}
	if err := s.UpdateGroupCallParticipants(ctx, "missing", []string{testAlice}, 1); !errors.Is(err, ErrGroupCallNotFound) {
		t.Fatalf("error = %v, want ErrGroupCallNotFound", err)
	}
}

func TestUpsertGroupCallCardRejectsIDCollision(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	started := time.Now().UTC()

	foreign := &model.Message{
		ID: "card-1", ChatID: "chat-other", FromID: testAlice, FromNick: "alice",
		Text: "taken", CreatedAt: started, UpdatedAt: started,
	}
	if err := s.DB().Create(foreign).Error; err != nil {
		t.Fatal(err)
	}

	card := &model.Message{
		ID: "card-1", ChatID: "chat-1", FromID: testAlice, FromNick: "alice",
		Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
	}
	if inserted, err := s.UpsertGroupCallCard(ctx, card); inserted || !errors.Is(err, ErrMessageIDConflict) {
		t.Fatalf("insert = %v, error = %v, want ErrMessageIDConflict", inserted, err)
	}
}

func TestUpsertGroupCallCardRejectsInvalidInput(t *testing.T) {
	tests := map[string]struct {
		kind   string
		callID string
	}{
		"wrong kind":      {kind: model.MessageKindText, callID: "call-1"},
		"missing call id": {kind: model.MessageKindGroupCall, callID: ""},
	}
	for name, tc := range tests {
		t.Run(name, func(t *testing.T) {
			s := newTestStore(t)
			card := &model.Message{
				ID: "card-1", ChatID: "chat-1", FromID: testAlice, FromNick: "alice",
				Kind: tc.kind, CallID: tc.callID, CreatedAt: time.Now().UTC(),
			}

			inserted, err := s.UpsertGroupCallCard(context.Background(), card)
			if inserted || !errors.Is(err, ErrGroupCallInvalidReplica) {
				t.Fatalf("insert = %v, error = %v, want ErrGroupCallInvalidReplica", inserted, err)
			}

			var count int64
			if err := s.DB().Model(&model.Message{}).Where("id = ?", card.ID).Count(&count).Error; err != nil {
				t.Fatal(err)
			}
			if count != 0 {
				t.Fatal("an invalid card was inserted")
			}
		})
	}
}

func TestDeleteFederatedGroupCallRemovesKeysAndRejectsOwnerRows(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	started := time.Now().UTC()

	if err := s.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-replica", ChatID: "chat-replica", Room: "chat:chat-replica",
		StartedBy: "alice:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.DB().Create(&model.GroupCall{
		ID: "call-owner", ChatID: "chat-owner", Room: "chat:chat-owner",
		StartedBy: testAlice, StartedAt: started,
		Status: model.GroupCallStatusActive,
	}).Error; err != nil {
		t.Fatal(err)
	}
	for _, callID := range []string{"call-replica", "call-owner"} {
		if err := s.DB().Create(&model.GroupCallKey{
			CallID: callID, Version: 1, Envelopes: "[]",
			CreatedBy: testAlice, CreatedAt: started,
		}).Error; err != nil {
			t.Fatal(err)
		}
	}

	if err := s.DeleteFederatedGroupCall(ctx, "call-replica"); err != nil {
		t.Fatal(err)
	}
	if _, ok := s.GetGroupCall(ctx, "call-replica"); ok {
		t.Fatal("replica was not deleted")
	}
	if _, ok := s.LatestGroupCallKey(ctx, "call-replica"); ok {
		t.Fatal("replica keys were not deleted")
	}

	if err := s.DeleteFederatedGroupCall(ctx, "call-owner"); err != nil {
		t.Fatal(err)
	}
	if _, ok := s.GetGroupCall(ctx, "call-owner"); !ok {
		t.Fatal("a locally owned call was deleted")
	}
	if _, ok := s.LatestGroupCallKey(ctx, "call-owner"); !ok {
		t.Fatal("keys of a locally owned call were deleted")
	}
}

func TestDeleteGroupCallsByChatRemovesCallsAndKeys(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	started := time.Now().UTC()

	calls := []model.GroupCall{
		{ID: "call-a1", ChatID: "chat-a", Room: "chat:chat-a", StartedBy: testAlice,
			StartedAt: started, Status: model.GroupCallStatusActive, OwnerServer: "remote.test"},
		{ID: "call-a2", ChatID: "chat-a", Room: "chat:chat-a", StartedBy: testAlice,
			StartedAt: started, Status: model.GroupCallStatusEnded, OwnerServer: "remote.test"},
		{ID: "call-b1", ChatID: "chat-b", Room: "chat:chat-b", StartedBy: testAlice,
			StartedAt: started, Status: model.GroupCallStatusActive, OwnerServer: "remote.test"},
	}
	for i := range calls {
		if err := s.DB().Create(&calls[i]).Error; err != nil {
			t.Fatal(err)
		}
		if err := s.DB().Create(&model.GroupCallKey{
			CallID: calls[i].ID, Version: 1, Envelopes: "[]",
			CreatedBy: testAlice, CreatedAt: started,
		}).Error; err != nil {
			t.Fatal(err)
		}
	}

	if err := s.DeleteGroupCallsByChat(ctx, "chat-a"); err != nil {
		t.Fatal(err)
	}

	for _, callID := range []string{"call-a1", "call-a2"} {
		if _, ok := s.GetGroupCall(ctx, callID); ok {
			t.Fatalf("%s survived chat deletion", callID)
		}
		if _, ok := s.LatestGroupCallKey(ctx, callID); ok {
			t.Fatalf("keys of %s survived chat deletion", callID)
		}
	}
	if _, ok := s.GetGroupCall(ctx, "call-b1"); !ok {
		t.Fatal("a call of another chat was deleted")
	}
	if _, ok := s.LatestGroupCallKey(ctx, "call-b1"); !ok {
		t.Fatal("keys of another chat were deleted")
	}
}

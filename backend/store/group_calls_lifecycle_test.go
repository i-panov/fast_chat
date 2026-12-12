package store

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"fast_chat/model"
	"fast_chat/store/migrations"
)

func TestCreateGroupCallRejectsMissingChat(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	if _, _, err := s.CreateGroupCall(ctx, "missing", testAlice, "call-1", "msg-1"); !errors.Is(err, ErrChatNotFound) {
		t.Fatalf("error = %v, want ErrChatNotFound", err)
	}
}

func TestCreateGroupCallRecoversMissingCard(t *testing.T) {
	s, alice, _, chat := newGroupCallFixture(t)
	ctx := context.Background()

	call, card, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, "call-1", "msg-1")
	if err != nil {
		t.Fatal(err)
	}
	// Admin tooling and older code could remove the card; join must survive.
	if err := s.DB().Exec("DELETE FROM messages WHERE id = ?", card.ID).Error; err != nil {
		t.Fatal(err)
	}

	again, restored, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, "call-2", "msg-2")
	if err != nil {
		t.Fatal(err)
	}
	if again.ID != call.ID {
		t.Fatalf("call = %q, want %q", again.ID, call.ID)
	}
	if restored.ID != "msg-2" || restored.CallID != call.ID || restored.Kind != model.MessageKindGroupCall {
		t.Fatalf("restored card = %+v", restored)
	}

	var cards int64
	if err := s.DB().Model(&model.Message{}).Where("call_id = ?", call.ID).Count(&cards).Error; err != nil {
		t.Fatal(err)
	}
	if cards != 1 {
		t.Fatalf("cards = %d, want 1", cards)
	}
}

func TestCreateGroupCallRejectsCardIDCollision(t *testing.T) {
	s, alice, bob, chat := newGroupCallFixture(t)
	ctx := context.Background()

	other, err := s.CreateGroupChat(ctx, "other", alice.ID, []string{bob.ID}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.AddMessage(ctx, other.ID, "", bob.ID, bob.Username, "taken", "taken-id", "", nil, false, ""); err != nil {
		t.Fatal(err)
	}

	if _, _, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, "call-1", "taken-id"); !errors.Is(err, ErrMessageIDConflict) {
		t.Fatalf("error = %v, want ErrMessageIDConflict", err)
	}

	var calls int64
	if err := s.DB().Model(&model.GroupCall{}).Count(&calls).Error; err != nil {
		t.Fatal(err)
	}
	if calls != 0 {
		t.Fatalf("calls = %d, want the transaction to roll back", calls)
	}
}

func TestCreateGroupCallRejectsCallIDFromAnotherChat(t *testing.T) {
	s, alice, bob, chat := newGroupCallFixture(t)
	ctx := context.Background()

	other, err := s.CreateGroupChat(ctx, "other", alice.ID, []string{bob.ID}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, "call-1", "msg-1"); err != nil {
		t.Fatal(err)
	}

	if _, _, err := s.CreateGroupCall(ctx, other.ID, bob.ID, "call-1", "msg-2"); !errors.Is(err, ErrGroupCallIDConflict) {
		t.Fatalf("error = %v, want ErrGroupCallIDConflict", err)
	}
	if _, err := s.GetMessage(ctx, other.ID, "msg-2"); !errors.Is(err, ErrMessageNotFound) {
		t.Fatalf("foreign card was written: %v", err)
	}
}

func TestCreateGroupCallRetryAfterEndAndNewCall(t *testing.T) {
	s, alice, bob, chat := newGroupCallFixture(t)
	ctx := context.Background()

	call, card, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, "call-1", "msg-1")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := s.EndGroupCall(ctx, call.ID, "empty", time.Now().UTC()); !ok {
		t.Fatal("end failed")
	}

	// A retry with the same call id returns the finished call and its card;
	// the service turns the non-active status into ErrGroupCallEnded.
	again, againCard, err := s.CreateGroupCall(ctx, chat.ID, bob.ID, "call-1", "msg-2")
	if err != nil {
		t.Fatal(err)
	}
	if again.ID != call.ID || again.Status != model.GroupCallStatusEnded || againCard.ID != card.ID {
		t.Fatalf("retry = %+v card=%+v", again, againCard)
	}

	// The partial unique index is free once the old call ended.
	next, _, err := s.CreateGroupCall(ctx, chat.ID, bob.ID, "call-2", "msg-3")
	if err != nil {
		t.Fatal(err)
	}
	if next.Status != model.GroupCallStatusActive || next.ID != "call-2" {
		t.Fatalf("next call = %+v", next)
	}
	active, ok := s.GetActiveGroupCall(ctx, chat.ID)
	if !ok || active.ID != "call-2" {
		t.Fatalf("active call = %+v, %v", active, ok)
	}
}

func TestGroupCallCardIsReadOnly(t *testing.T) {
	s, alice, _, chat := newGroupCallFixture(t)
	ctx := context.Background()

	_, card, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, "call-1", "msg-1")
	if err != nil {
		t.Fatal(err)
	}
	edited := true
	encryptedPayload := "ciphertext"

	checks := map[string]error{
		"edit": func() error {
			_, err := s.EditMessage(ctx, chat.ID, "", card.ID, alice.ID, "new", nil, false, &edited, &encryptedPayload)
			return err
		}(),
		"delete":       s.DeleteMessage(ctx, chat.ID, card.ID, alice.ID),
		"admin delete": s.DeleteMessageAsAdmin(ctx, chat.ID, card.ID, nil),
		"raw edit":     s.EditRawMessage(ctx, chat.ID, card.ID, "new", time.Now().UTC(), nil, false, nil, nil),
		"raw delete":   s.DeleteRawMessage(ctx, chat.ID, card.ID),
		"add files":    s.AddMessageFiles(ctx, card.ID, []string{"file-1"}),
		"set files":    s.SetMessageFiles(ctx, card.ID, []string{"file-1"}),
		"reaction":     s.AddMessageReaction(ctx, card.ID, alice.ID, "👍"),
		"reply": func() error {
			_, _, err := s.AddMessage(ctx, chat.ID, "", alice.ID, alice.Username, "reply", "reply-1", card.ID, nil, false, "")
			return err
		}(),
	}

	for name, err := range checks {
		if !errors.Is(err, ErrSystemMessageReadOnly) {
			t.Errorf("%s error = %v, want ErrSystemMessageReadOnly", name, err)
		}
	}
}

func TestEndGroupCallClampsAndKeepsEmptyReason(t *testing.T) {
	s, alice, _, chat := newGroupCallFixture(t)
	ctx := context.Background()

	call, _, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, "call-1", "msg-1")
	if err != nil {
		t.Fatal(err)
	}

	ended, ok := s.EndGroupCall(ctx, call.ID, "", call.StartedAt.Add(-time.Hour))
	if !ok {
		t.Fatal("end failed")
	}
	if ended.EndReason != "" {
		t.Fatalf("reason = %q, want empty", ended.EndReason)
	}
	if ended.EndedAt == nil || ended.EndedAt.Before(ended.StartedAt) {
		t.Fatalf("ended at %v before start %v", ended.EndedAt, ended.StartedAt)
	}
}

func TestSetGroupCallPeakEdges(t *testing.T) {
	s, alice, _, chat := newGroupCallFixture(t)
	ctx := context.Background()

	if err := s.SetGroupCallPeak(ctx, "missing", 5); err != nil {
		t.Fatalf("missing call: %v", err)
	}

	call, _, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, "call-1", "msg-1")
	if err != nil {
		t.Fatal(err)
	}

	for _, peak := range []int{0, -3} {
		if err := s.SetGroupCallPeak(ctx, call.ID, peak); err != nil {
			t.Fatal(err)
		}
		got, _ := s.GetGroupCall(ctx, call.ID)
		if got.PeakParticipants != 0 {
			t.Fatalf("peak after %d = %d, want 0", peak, got.PeakParticipants)
		}
	}

	if _, ok := s.EndGroupCall(ctx, call.ID, "empty", time.Now().UTC()); !ok {
		t.Fatal("end failed")
	}
	if err := s.SetGroupCallPeak(ctx, call.ID, 4); err != nil {
		t.Fatal(err)
	}
	got, _ := s.GetGroupCall(ctx, call.ID)
	if got.PeakParticipants != 4 {
		t.Fatalf("peak after end = %d, want 4", got.PeakParticipants)
	}
}

func TestAddMessageStoresTextKind(t *testing.T) {
	s, _, bob, chat := newGroupCallFixture(t)
	ctx := context.Background()

	msg, _, err := s.AddMessage(ctx, chat.ID, "", bob.ID, bob.Username, "hello", "m1", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}
	if msg.Kind != model.MessageKindText {
		t.Fatalf("returned kind = %q, want text", msg.Kind)
	}

	stored, err := s.GetMessage(ctx, chat.ID, msg.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Kind != model.MessageKindText {
		t.Fatalf("stored kind = %q, want text", stored.Kind)
	}
}

func TestDeleteChatEndsCallAndDropsKeys(t *testing.T) {
	s, alice, _, chat := newGroupCallFixture(t)
	ctx := context.Background()

	call, _, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, "call-1", "msg-1")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.PutGroupCallKey(ctx, &model.GroupCallKey{
		CallID: call.ID, Version: 1, Envelopes: "[]", CreatedBy: alice.ID, CreatedAt: time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}

	if err := s.DeleteChat(ctx, chat.ID); err != nil {
		t.Fatal(err)
	}

	ended, ok := s.GetGroupCall(ctx, call.ID)
	if !ok || ended.Status != model.GroupCallStatusEnded || ended.EndReason != "chat_deleted" {
		t.Fatalf("call after chat delete = %+v, %v", ended, ok)
	}
	if _, ok := s.LatestGroupCallKey(ctx, call.ID); ok {
		t.Fatal("key survived the chat deletion")
	}
}

func TestCreateGroupCallConcurrentJoinsShareOneCall(t *testing.T) {
	db, err := InitDB(t.Context(), filepath.Join(t.TempDir(), "concurrent.db"))
	if err != nil {
		t.Fatal(err)
	}
	s := New(db)
	ctx := context.Background()

	alice := createTestUser(t, s, "alice")
	bob := createTestUser(t, s, "bob")
	chat, err := s.CreateGroupChat(ctx, "team", alice.ID, []string{bob.ID}, "")
	if err != nil {
		t.Fatal(err)
	}

	const workers = 8

	results := make(chan error, workers)
	var wg sync.WaitGroup

	for i := range workers {
		wg.Add(1)

		go func(i int) {
			defer wg.Done()

			_, _, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, fmt.Sprintf("call-%d", i), fmt.Sprintf("msg-%d", i))
			results <- err
		}(i)
	}

	wg.Wait()
	close(results)

	for err := range results {
		if err != nil {
			t.Fatalf("concurrent create: %v", err)
		}
	}

	var calls int64
	if err := db.Model(&model.GroupCall{}).Count(&calls).Error; err != nil {
		t.Fatal(err)
	}
	if calls != 1 {
		t.Fatalf("stored calls = %d, want 1", calls)
	}

	var cards int64
	if err := db.Model(&model.Message{}).Where("kind = ?", model.MessageKindGroupCall).Count(&cards).Error; err != nil {
		t.Fatal(err)
	}
	if cards != 1 {
		t.Fatalf("stored cards = %d, want 1", cards)
	}
}

func TestInitDBKeepsGroupCallSchemaOnSecondBoot(t *testing.T) {
	dsn := filepath.Join(t.TempDir(), "twice.db")

	first, err := InitDB(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	s := New(first)
	ctx := context.Background()

	alice := createTestUser(t, s, "alice")
	chat, err := s.CreateGroupChat(ctx, "team", alice.ID, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	call, _, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, "call-1", "msg-1")
	if err != nil {
		t.Fatal(err)
	}

	sqlDB, err := first.DB()
	if err != nil {
		t.Fatal(err)
	}
	if err := sqlDB.Close(); err != nil {
		t.Fatal(err)
	}

	second, err := InitDB(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}

	stored, ok := New(second).GetGroupCall(ctx, call.ID)
	if !ok || stored.Status != model.GroupCallStatusActive {
		t.Fatalf("call after second boot = %+v, %v", stored, ok)
	}

	var indexes []struct{ Name string }
	if err := second.Raw("PRAGMA index_list('group_calls')").Scan(&indexes).Error; err != nil {
		t.Fatal(err)
	}
	count := 0
	for _, index := range indexes {
		if index.Name == migrations.GroupCallActiveIndexName {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("active-call index count = %d, want 1", count)
	}
}

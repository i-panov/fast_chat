package store

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"

	"fast_chat/model"
)

func containsIndex(indexes []struct{ Name string }, name string) bool {
	for _, index := range indexes {
		if index.Name == name {
			return true
		}
	}

	return false
}

func TestGroupCallMigrationCreatesCardKindAndActiveIndex(t *testing.T) {
	s := newTestStore(t)

	if !s.DB().Migrator().HasColumn(&model.Message{}, "kind") {
		t.Fatal("messages.kind is missing")
	}
	if !s.DB().Migrator().HasColumn(&model.Message{}, "call_id") {
		t.Fatal("messages.call_id is missing")
	}

	var indexes []struct{ Name string }
	if err := s.DB().Raw("PRAGMA index_list('group_calls')").Scan(&indexes).Error; err != nil {
		t.Fatal(err)
	}
	if !containsIndex(indexes, groupCallActiveIndexName) {
		t.Fatal("active-call partial index is missing")
	}
}

func TestGroupCallActiveIndexRejectsSecondActiveCall(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	started := time.Now().UTC()

	first := model.GroupCall{
		ID:        "call-1",
		ChatID:    "chat-1",
		Room:      "chat:chat-1",
		StartedBy: testAlice,
		StartedAt: started,
		Status:    model.GroupCallStatusActive,
	}
	if err := s.DB().WithContext(ctx).Create(&first).Error; err != nil {
		t.Fatal(err)
	}

	duplicate := model.GroupCall{
		ID:        "call-2",
		ChatID:    "chat-1",
		Room:      "chat:chat-1",
		StartedBy: testBob,
		StartedAt: started,
		Status:    model.GroupCallStatusActive,
	}
	if err := s.DB().WithContext(ctx).Create(&duplicate).Error; err == nil {
		t.Fatal("second active call in the same chat was accepted")
	}

	// Ended rows and other chats must not collide with the partial index.
	ended := model.GroupCall{
		ID:        "call-3",
		ChatID:    "chat-1",
		Room:      "chat:chat-1",
		StartedBy: testAlice,
		StartedAt: started,
		Status:    model.GroupCallStatusEnded,
	}
	if err := s.DB().WithContext(ctx).Create(&ended).Error; err != nil {
		t.Fatalf("ended call was rejected: %v", err)
	}

	otherChat := model.GroupCall{
		ID:        "call-4",
		ChatID:    "chat-2",
		Room:      "chat:chat-2",
		StartedBy: testAlice,
		StartedAt: started,
		Status:    model.GroupCallStatusActive,
	}
	if err := s.DB().WithContext(ctx).Create(&otherChat).Error; err != nil {
		t.Fatalf("active call in another chat was rejected: %v", err)
	}
}

func TestGroupCallKeyUsesCallAndVersionAsPrimaryKey(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	now := time.Now().UTC()

	key := model.GroupCallKey{
		CallID:    "call-1",
		Version:   1,
		Envelopes: `[{"deviceId":"device-1"}]`,
		CreatedBy: testAlice,
		CreatedAt: now,
	}
	if err := s.DB().WithContext(ctx).Create(&key).Error; err != nil {
		t.Fatal(err)
	}

	duplicate := model.GroupCallKey{
		CallID:    "call-1",
		Version:   1,
		Envelopes: `[{"deviceId":"device-2"}]`,
		CreatedBy: testBob,
		CreatedAt: now,
	}
	if err := s.DB().WithContext(ctx).Create(&duplicate).Error; err == nil {
		t.Fatal("duplicate call key version was accepted")
	}

	next := model.GroupCallKey{
		CallID:    "call-1",
		Version:   2,
		Envelopes: `[{"deviceId":"device-1"}]`,
		CreatedBy: testAlice,
		CreatedAt: now,
	}
	if err := s.DB().WithContext(ctx).Create(&next).Error; err != nil {
		t.Fatalf("next key version was rejected: %v", err)
	}
}

// legacyMessage is the messages table before group calls: same columns and
// types as model.Message, minus kind and call_id. AutoMigrating it first keeps
// the upgrade test on the path a real database takes.
type legacyMessage struct {
	ID               string `gorm:"primaryKey"`
	ChatID           string `gorm:"index;not null"`
	ThreadID         string
	FromID           string    `gorm:"not null"`
	FromNick         string    `gorm:"not null"`
	Text             string    `gorm:"not null"`
	Encrypted        bool      `gorm:"not null;default:false"`
	EncryptedPayload string    `gorm:"not null;default:''"`
	CreatedAt        time.Time `gorm:"not null"`
	UpdatedAt        time.Time `gorm:"not null"`
}

func (legacyMessage) TableName() string { return "messages" }

// TestInitDBMigratesLegacyMessagesToTextKind pins the upgrade path: the kind
// column arrives with a default, so rows written before group calls exist must
// read as text messages without a separate full-table update.
func TestInitDBMigratesLegacyMessagesToTextKind(t *testing.T) {
	dsn := filepath.Join(t.TempDir(), "legacy.db")

	legacy, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := legacy.AutoMigrate(&legacyMessage{}); err != nil {
		t.Fatal(err)
	}

	created := time.Now().UTC().Add(-time.Hour)
	if err := legacy.Create(&legacyMessage{
		ID:        "legacy-1",
		ChatID:    "chat-1",
		FromID:    "alice:test",
		FromNick:  "alice",
		Text:      "hello",
		CreatedAt: created,
		UpdatedAt: created,
	}).Error; err != nil {
		t.Fatal(err)
	}

	sqlDB, err := legacy.DB()
	if err != nil {
		t.Fatal(err)
	}
	if err := sqlDB.Close(); err != nil {
		t.Fatal(err)
	}

	db, err := InitDB(dsn)
	if err != nil {
		t.Fatal(err)
	}

	var kind string
	if err := db.Raw("SELECT kind FROM messages WHERE id = 'legacy-1'").Scan(&kind).Error; err != nil {
		t.Fatal(err)
	}
	if kind != "text" {
		t.Fatalf("legacy message kind = %q, want text", kind)
	}
	if kind := messageKind(t, db, "legacy-1"); kind != "text" {
		t.Fatalf("legacy message kind via model = %q, want text", kind)
	}
}

func messageKind(t *testing.T, db *gorm.DB, id string) string {
	t.Helper()

	var msg model.Message
	if err := db.Where("id = ?", id).First(&msg).Error; err != nil {
		t.Fatal(err)
	}

	return msg.Kind
}

func newGroupCallFixture(t *testing.T) (*Store, *model.User, *model.User, *model.Chat) {
	t.Helper()

	s := newTestStore(t)
	alice := createTestUser(t, s, "alice")
	bob := createTestUser(t, s, "bob")
	chat, err := s.CreateGroupChat(context.Background(), "team", alice.ID, []string{bob.ID}, "")
	if err != nil {
		t.Fatal(err)
	}

	return s, alice, bob, chat
}

func TestCreateGroupCallWritesCardAndIsIdempotent(t *testing.T) {
	s, alice, bob, chat := newGroupCallFixture(t)
	ctx := context.Background()

	call, card, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, "call-1", "msg-1")
	if err != nil {
		t.Fatal(err)
	}
	if call.Status != model.GroupCallStatusActive {
		t.Fatalf("call status = %q, want active", call.Status)
	}
	if call.Room != "chat:"+chat.ID {
		t.Fatalf("call room = %q", call.Room)
	}
	if card.Kind != model.MessageKindGroupCall || card.CallID != "call-1" {
		t.Fatalf("card = %+v", card)
	}
	if card.FromID != alice.ID || card.FromNick != alice.Username {
		t.Fatalf("card author = %q/%q", card.FromID, card.FromNick)
	}
	if card.Text != "" || card.Encrypted {
		t.Fatalf("card carries user content: %+v", card)
	}

	again, againCard, err := s.CreateGroupCall(ctx, chat.ID, bob.ID, "call-2", "msg-2")
	if err != nil {
		t.Fatal(err)
	}
	if again.ID != call.ID {
		t.Fatalf("second create returned %q, want the active call %q", again.ID, call.ID)
	}
	if againCard.ID != card.ID {
		t.Fatalf("second create returned card %q, want %q", againCard.ID, card.ID)
	}
	if _, err := s.GetMessage(ctx, chat.ID, "msg-2"); !errors.Is(err, ErrMessageNotFound) {
		t.Fatalf("second card was written: %v", err)
	}
}

func TestGetGroupCallByChatAndID(t *testing.T) {
	s, alice, _, chat := newGroupCallFixture(t)
	ctx := context.Background()

	if _, ok := s.GetActiveGroupCall(ctx, chat.ID); ok {
		t.Fatal("chat without a call reports an active one")
	}

	call, _, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, "call-1", "msg-1")
	if err != nil {
		t.Fatal(err)
	}

	active, ok := s.GetActiveGroupCall(ctx, chat.ID)
	if !ok || active.ID != call.ID {
		t.Fatalf("active call = %+v, %v", active, ok)
	}
	byID, ok := s.GetGroupCall(ctx, call.ID)
	if !ok || byID.ID != call.ID {
		t.Fatalf("call by id = %+v, %v", byID, ok)
	}
	if _, ok := s.GetGroupCall(ctx, "missing"); ok {
		t.Fatal("missing call was found")
	}
}

func TestEndGroupCallIsIdempotent(t *testing.T) {
	s, alice, _, chat := newGroupCallFixture(t)
	ctx := context.Background()

	call, _, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, "call-1", "msg-1")
	if err != nil {
		t.Fatal(err)
	}

	endedAt := time.Now().UTC()
	ended, ok := s.EndGroupCall(ctx, call.ID, "empty", endedAt)
	if !ok || ended.Status != model.GroupCallStatusEnded || ended.EndReason != "empty" {
		t.Fatalf("ended call = %+v, %v", ended, ok)
	}
	if ended.EndedAt == nil || !ended.EndedAt.Equal(endedAt) {
		t.Fatalf("ended at = %v, want %v", ended.EndedAt, endedAt)
	}
	if _, ok := s.GetActiveGroupCall(ctx, chat.ID); ok {
		t.Fatal("ended call is still active")
	}

	// A late webhook must not rewrite the reason or the end instant.
	again, ok := s.EndGroupCall(ctx, call.ID, "livekit_error", endedAt.Add(time.Minute))
	if !ok || again.EndReason != "empty" || !again.EndedAt.Equal(endedAt) {
		t.Fatalf("second end = %+v, %v", again, ok)
	}
	if _, ok := s.EndGroupCall(ctx, "missing", "empty", endedAt); ok {
		t.Fatal("missing call was ended")
	}
}

func TestEndActiveGroupCallReportsOnlyTheTransition(t *testing.T) {
	s, alice, _, chat := newGroupCallFixture(t)
	ctx := context.Background()

	call, _, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, "call-1", "msg-1")
	if err != nil {
		t.Fatal(err)
	}

	endedAt := time.Now().UTC()
	ended, changed, err := s.EndActiveGroupCall(ctx, call.ID, "empty", endedAt)
	if err != nil || !changed {
		t.Fatalf("first end changed = %v, err = %v", changed, err)
	}
	if ended.Status != model.GroupCallStatusEnded || ended.EndReason != "empty" {
		t.Fatalf("ended call = %+v", ended)
	}

	again, changed, err := s.EndActiveGroupCall(ctx, call.ID, "livekit_error", endedAt.Add(time.Minute))
	if err != nil || changed {
		t.Fatalf("second end changed = %v, err = %v", changed, err)
	}
	if again.EndReason != "empty" || !again.EndedAt.Equal(endedAt) {
		t.Fatalf("second end = %+v, want the original end state", again)
	}

	missing, changed, err := s.EndActiveGroupCall(ctx, "missing", "empty", endedAt)
	if err != nil || changed || missing != nil {
		t.Fatalf("missing end = %+v, changed = %v, err = %v", missing, changed, err)
	}
}

func TestSetGroupCallPeakNeverLowers(t *testing.T) {
	s, alice, _, chat := newGroupCallFixture(t)
	ctx := context.Background()

	call, _, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, "call-1", "msg-1")
	if err != nil {
		t.Fatal(err)
	}

	for _, step := range []struct {
		set  int
		want int
	}{{3, 3}, {2, 3}, {5, 5}} {
		if err := s.SetGroupCallPeak(ctx, call.ID, step.set); err != nil {
			t.Fatal(err)
		}
		got, ok := s.GetGroupCall(ctx, call.ID)
		if !ok || got.PeakParticipants != step.want {
			t.Fatalf("peak after %d = %d, want %d", step.set, got.PeakParticipants, step.want)
		}
	}
}

func TestPutGroupCallKeyRejectsStaleVersion(t *testing.T) {
	s, alice, _, chat := newGroupCallFixture(t)
	ctx := context.Background()
	now := time.Now().UTC()

	call, _, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, "call-1", "msg-1")
	if err != nil {
		t.Fatal(err)
	}

	put := func(version int) error {
		return s.PutGroupCallKey(ctx, &model.GroupCallKey{
			CallID:    call.ID,
			Version:   version,
			Envelopes: `[{"deviceId":"device-1"}]`,
			CreatedBy: alice.ID,
			CreatedAt: now,
		})
	}

	if err := put(1); err != nil {
		t.Fatal(err)
	}
	if err := put(3); err != nil {
		t.Fatal(err)
	}
	if err := put(2); !errors.Is(err, ErrGroupCallKeyStale) {
		t.Fatalf("stale version error = %v", err)
	}
	if err := put(3); !errors.Is(err, ErrGroupCallKeyStale) {
		t.Fatalf("duplicate version error = %v", err)
	}

	latest, ok := s.LatestGroupCallKey(ctx, call.ID)
	if !ok || latest.Version != 3 {
		t.Fatalf("latest key = %+v, %v", latest, ok)
	}
	if _, ok := s.LatestGroupCallKey(ctx, "missing"); ok {
		t.Fatal("missing call has a key")
	}
}

func TestPutGroupCallKeyRequiresActiveCall(t *testing.T) {
	s, alice, _, chat := newGroupCallFixture(t)
	ctx := context.Background()
	now := time.Now().UTC()

	if err := s.PutGroupCallKey(ctx, &model.GroupCallKey{
		CallID: "missing", Version: 1, Envelopes: "[]", CreatedBy: alice.ID, CreatedAt: now,
	}); !errors.Is(err, ErrGroupCallNotFound) {
		t.Fatalf("missing call error = %v", err)
	}

	call, _, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, "call-1", "msg-1")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := s.EndGroupCall(ctx, call.ID, "empty", now); !ok {
		t.Fatal("end failed")
	}
	if err := s.PutGroupCallKey(ctx, &model.GroupCallKey{
		CallID: call.ID, Version: 1, Envelopes: "[]", CreatedBy: alice.ID, CreatedAt: now,
	}); !errors.Is(err, ErrGroupCallNotActive) {
		t.Fatalf("ended call error = %v", err)
	}
}

func TestPutGroupCallKeyStoresCreatedAtInUTC(t *testing.T) {
	s, alice, _, chat := newGroupCallFixture(t)
	ctx := context.Background()

	call, _, err := s.CreateGroupCall(ctx, chat.ID, alice.ID, "call-1", "msg-1")
	if err != nil {
		t.Fatal(err)
	}

	zone := time.FixedZone("UTC+3", 3*60*60)
	createdAt := time.Now().In(zone)
	if err := s.PutGroupCallKey(ctx, &model.GroupCallKey{
		CallID: call.ID, Version: 1, Envelopes: "[]", CreatedBy: alice.ID, CreatedAt: createdAt,
	}); err != nil {
		t.Fatal(err)
	}

	latest, ok := s.LatestGroupCallKey(ctx, call.ID)
	if !ok {
		t.Fatal("key not stored")
	}
	if _, offset := latest.CreatedAt.Zone(); offset != 0 {
		t.Fatalf("stored offset = %d, want UTC", offset)
	}
}

func TestGroupCallCardIsNotUnreadOrLastMessage(t *testing.T) {
	s, alice, bob, chat := newGroupCallFixture(t)
	ctx := context.Background()

	message, _, err := s.AddMessage(ctx, chat.ID, "", bob.ID, bob.Username, "hello", "m1", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}

	call, card, err := s.CreateGroupCall(ctx, chat.ID, bob.ID, "call-1", "msg-1")
	if err != nil {
		t.Fatal(err)
	}
	if !card.CreatedAt.After(message.CreatedAt) {
		t.Fatalf("card %v is not newer than the message %v", card.CreatedAt, message.CreatedAt)
	}

	counts, err := s.UnreadCountsByChats(ctx, alice.ID, []string{chat.ID})
	if err != nil {
		t.Fatal(err)
	}
	if counts[chat.ID] != 1 {
		t.Fatalf("unread = %d, want only the text message", counts[chat.ID])
	}

	last, err := s.LastMessagesByChats(ctx, []string{chat.ID})
	if err != nil {
		t.Fatal(err)
	}
	if got := last[chat.ID]; got == nil || got.ID != message.ID {
		t.Fatalf("last message = %+v, want the text message %q", got, message.ID)
	}

	// A chat whose only content is a call card has no preview and no badge.
	other, err := s.CreateGroupChat(ctx, "calls only", alice.ID, []string{bob.ID}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.CreateGroupCall(ctx, other.ID, bob.ID, "call-2", "msg-2"); err != nil {
		t.Fatal(err)
	}

	counts, err = s.UnreadCountsByChats(ctx, alice.ID, []string{other.ID})
	if err != nil {
		t.Fatal(err)
	}
	if counts[other.ID] != 0 {
		t.Fatalf("unread for a calls-only chat = %d, want 0", counts[other.ID])
	}
	last, err = s.LastMessagesByChats(ctx, []string{other.ID})
	if err != nil {
		t.Fatal(err)
	}
	if got, ok := last[other.ID]; ok {
		t.Fatalf("calls-only chat preview = %+v, want none", got)
	}

	// The call view still resolves the card directly.
	if got, err := s.GetMessage(ctx, chat.ID, card.ID); err != nil || got.CallID != call.ID {
		t.Fatalf("card lookup = %+v, %v", got, err)
	}
}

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
	db, err := InitDB(filepath.Join(t.TempDir(), "concurrent.db"))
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

	first, err := InitDB(dsn)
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

	second, err := InitDB(dsn)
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
		if index.Name == groupCallActiveIndexName {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("active-call index count = %d, want 1", count)
	}
}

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

package store

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"

	"fast_chat/model"
	"fast_chat/store/migrations"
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
	if !containsIndex(indexes, migrations.GroupCallActiveIndexName) {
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

	db, err := InitDB(t.Context(), dsn)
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

// Call keys of a long-ended call are pruned; a live call keeps its keys, and
// so does one that ended inside the retention window.
func TestPruneGroupCallKeysBefore(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	alice := createTestUser(t, s, "alice")
	group, err := s.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}

	endedCall, _, err := s.CreateGroupCall(ctx, group.ID, alice.ID, "call-ended", "card-ended")
	if err != nil {
		t.Fatal(err)
	}

	// Keys are only accepted while the call is active.
	oldKey := &model.GroupCallKey{CallID: endedCall.ID, Version: 1, Envelopes: "[]", CreatedBy: alice.ID, CreatedAt: time.Now().UTC()}
	if err := s.PutGroupCallKey(ctx, oldKey); err != nil {
		t.Fatal(err)
	}

	// The call has to have started before it can have ended in the past: the
	// end instant is clamped to the start.
	cutoff := time.Now().UTC().Add(-7 * 24 * time.Hour)
	if err := s.DB().Model(&model.GroupCall{}).Where("id = ?", endedCall.ID).
		Update("started_at", cutoff.Add(-2*time.Hour)).Error; err != nil {
		t.Fatal(err)
	}
	if _, ok := s.EndGroupCall(ctx, endedCall.ID, "test", cutoff.Add(-time.Hour)); !ok {
		t.Fatal("the call was not ended")
	}

	// A second chat with an active call: its keys must survive.
	other, err := s.CreateGroupChat(ctx, "active-team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	activeCall, _, err := s.CreateGroupCall(ctx, other.ID, alice.ID, "call-active", "card-active")
	if err != nil {
		t.Fatal(err)
	}
	liveKey := &model.GroupCallKey{CallID: activeCall.ID, Version: 1, Envelopes: "[]", CreatedBy: alice.ID, CreatedAt: time.Now().UTC()}
	if err := s.PutGroupCallKey(ctx, liveKey); err != nil {
		t.Fatal(err)
	}

	removed, err := s.PruneGroupCallKeysBefore(ctx, cutoff)
	if err != nil {
		t.Fatal(err)
	}
	if removed != 1 {
		t.Fatalf("removed %d keys, want the one of the ended call", removed)
	}
	if _, ok := s.LatestGroupCallKey(ctx, endedCall.ID); ok {
		t.Error("the key of an ended call survived")
	}
	if _, ok := s.LatestGroupCallKey(ctx, activeCall.ID); !ok {
		t.Error("the key of an active call was pruned")
	}
}

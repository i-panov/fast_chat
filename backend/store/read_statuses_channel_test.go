package store

import (
	"context"
	"testing"
	"time"

	"fast_chat/model"
)

//nolint:gocyclo // one scenario covers watermark, repeat, second reader and self-read
func TestMarkChannelMessagesReadCountsViewsOnce(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	owner := createTestUser(t, s, "owner")
	sub1 := createTestUser(t, s, "sub1")
	sub2 := createTestUser(t, s, "sub2")

	chat, err := s.CreateChannel(ctx, "News", owner.ID, "", "server", "news")
	if err != nil {
		t.Fatal(err)
	}
	for _, userID := range []string{sub1.ID, sub2.ID} {
		if err := s.AddChatMember(ctx, chat.ID, userID, 500); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.DB().Model(&ChatMember{}).Where("chat_id = ?", chat.ID).
		Update("last_read_at", nil).Error; err != nil {
		t.Fatal(err)
	}

	t0 := time.Date(2026, 12, 14, 10, 0, 0, 0, time.UTC)
	msg1, _, err := s.AddMessage(ctx, chat.ID, "", owner.ID, "owner", "one", "m1", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}
	msg2, _, err := s.AddMessage(ctx, chat.ID, "", owner.ID, "owner", "two", "m2", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.DB().Model(&model.Message{}).Where("id = ?", msg1.ID).Update("created_at", t0).Error; err != nil {
		t.Fatal(err)
	}
	if err := s.DB().Model(&model.Message{}).Where("id = ?", msg2.ID).Update("created_at", t0.Add(time.Minute)).Error; err != nil {
		t.Fatal(err)
	}

	counts, err := s.MarkChannelMessagesRead(ctx, chat.ID, sub1.ID, t0.Add(2*time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if counts[msg1.ID] != 1 || counts[msg2.ID] != 1 {
		t.Fatalf("first read counts = %v, want both 1", counts)
	}

	// A repeated mark with the same/later watermark must not double count.
	counts, err = s.MarkChannelMessagesRead(ctx, chat.ID, sub1.ID, t0.Add(3*time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if len(counts) != 0 {
		t.Fatalf("repeat read counts = %v, want none", counts)
	}

	// A second subscriber adds one view; the owner reading their own post
	// does not count themselves.
	msg3, _, err := s.AddMessage(ctx, chat.ID, "", owner.ID, "owner", "three", "m3", "", nil, false, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.DB().Model(&model.Message{}).Where("id = ?", msg3.ID).Update("created_at", t0.Add(3*time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	counts, err = s.MarkChannelMessagesRead(ctx, chat.ID, sub2.ID, t0.Add(4*time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if counts[msg1.ID] != 2 || counts[msg2.ID] != 2 || counts[msg3.ID] != 1 {
		t.Fatalf("second subscriber counts = %v", counts)
	}
	if counts, err = s.MarkChannelMessagesRead(ctx, chat.ID, owner.ID, t0.Add(5*time.Minute)); err != nil || len(counts) != 0 {
		t.Fatalf("owner self views = %v err=%v, want none", counts, err)
	}

	var readRows int64
	if err := s.DB().Model(&model.MessageReadStatus{}).
		Where("message_id IN ?", []string{msg1.ID, msg2.ID, msg3.ID}).
		Count(&readRows).Error; err != nil {
		t.Fatal(err)
	}
	if readRows != 0 {
		t.Fatalf("channel read rows = %d, want 0", readRows)
	}

	messages, _, _, err := s.GetMessagesPaginatedE(ctx, chat.ID, 10, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) != 3 {
		t.Fatalf("messages = %d, want 3", len(messages))
	}
	if messages[0].ViewCount != 2 {
		t.Fatalf("first message view_count = %d, want 2", messages[0].ViewCount)
	}
}

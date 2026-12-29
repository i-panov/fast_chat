package store

import (
	"context"
	"testing"
	"time"

	"fast_chat/model"
)

func TestServerSettingsSingletonAndAuditTransaction(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	row, err := s.GetServerSettings(ctx)
	if err != nil || row != nil {
		t.Fatalf("fresh settings = %+v err=%v, want nil", row, err)
	}

	edit, del := 0, -1
	audit := &model.AdminAuditLog{
		ActorID:    "admin:test",
		Action:     "settings.update",
		TargetType: "settings",
		TargetID:   "message_ttl",
		Detail:     "edit=0 delete=-1",
	}
	settings := model.ServerSettings{
		MessageEditTTL:   &edit,
		MessageDeleteTTL: &del,
		UpdatedAt:        time.Now().UTC(),
		UpdatedBy:        "admin:test",
	}
	if err := s.SetServerSettings(ctx, settings, audit); err != nil {
		t.Fatal(err)
	}
	row, err = s.GetServerSettings(ctx)
	if err != nil || row == nil {
		t.Fatalf("settings = %+v err=%v", row, err)
	}
	if row.MessageEditTTL == nil || *row.MessageEditTTL != 0 {
		t.Fatalf("stored = %+v, want edit=0", row)
	}
	if row.MessageDeleteTTL == nil || *row.MessageDeleteTTL != -1 {
		t.Fatalf("stored = %+v, want delete=-1", row)
	}

	// A second write updates the same singleton row instead of inserting one.
	edit, del = 60, 30
	if err := s.SetServerSettings(ctx, model.ServerSettings{
		MessageEditTTL: &edit, MessageDeleteTTL: &del,
		UpdatedAt: time.Now().UTC(), UpdatedBy: "other:test",
	}, nil); err != nil {
		t.Fatal(err)
	}
	row, err = s.GetServerSettings(ctx)
	if err != nil || row == nil || *row.MessageEditTTL != 60 || *row.MessageDeleteTTL != 30 {
		t.Fatalf("updated = %+v err=%v", row, err)
	}
	var count int64
	if err := s.DB().Model(&model.ServerSettings{}).Count(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("settings rows = %d, want 1", count)
	}
}

package service

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"fast_chat/config"
	"fast_chat/model"
)

//nolint:gocyclo // one test walks precedence, cache invalidation, persistence and audit together
func TestAdminMessageSettingsPrecedenceCacheAndAudit(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	alice, _ := newAdminUser(t, s, "alice")
	if err := s.repos.Admin.AdminSetUserAdmin(ctx, alice.ID, true, nil); err != nil {
		t.Fatal(err)
	}

	// No database override: the configured values win.
	s.cfg.MessageEditTTL = 300
	s.cfg.MessageDeleteTTL = 120
	if got := s.EffectiveMessageTTLs(ctx); got.EditTTL != 300 || got.DeleteTTL != 120 {
		t.Fatalf("configured TTLs = %+v, want 300/120", got)
	}
	initial, err := s.AdminGetServerSettings(ctx, alice.ID)
	if err != nil {
		t.Fatal(err)
	}
	if initial.MessageEditTTL != 300 || initial.MessageDeleteTTL != 120 {
		t.Fatalf("admin view = %+v, want 300/120", initial)
	}
	if initial.UpdatedAt != nil || initial.UpdatedBy != "" {
		t.Fatalf("fresh settings carry change metadata: %+v", initial)
	}

	// Administrator override applies immediately (cache is replaced, not
	// left stale for the 2s read TTL).
	if err := s.AdminSetServerSettings(ctx, alice.ID, 0, -1); err != nil {
		t.Fatal(err)
	}
	if got := s.EffectiveMessageTTLs(ctx); got.EditTTL != 0 || got.DeleteTTL != -1 {
		t.Fatalf("overridden TTLs = %+v, want 0/-1", got)
	}

	updated, err := s.AdminGetServerSettings(ctx, alice.ID)
	if err != nil {
		t.Fatal(err)
	}
	if updated.MessageEditTTL != 0 || updated.MessageDeleteTTL != -1 {
		t.Fatalf("updated admin view = %+v, want 0/-1", updated)
	}
	if updated.UpdatedAt == nil || updated.UpdatedBy != alice.ID {
		t.Fatalf("updated metadata = %+v", updated)
	}

	stored, err := s.repos.Admin.GetServerSettings(ctx)
	if err != nil || stored == nil {
		t.Fatalf("stored settings = %+v err=%v", stored, err)
	}
	if stored.MessageEditTTL == nil || *stored.MessageEditTTL != 0 {
		t.Fatalf("stored settings = %+v, want edit=0", stored)
	}
	if stored.MessageDeleteTTL == nil || *stored.MessageDeleteTTL != -1 {
		t.Fatalf("stored settings = %+v, want delete=-1", stored)
	}

	entries, err := s.AdminListAudit(ctx, alice.ID, 0)
	if err != nil {
		t.Fatal(err)
	}
	foundAudit := false
	for _, entry := range entries {
		if entry.Action == "settings.update" && entry.TargetType == "settings" && entry.TargetID == "message_ttl" {
			foundAudit = true
		}
	}
	if !foundAudit {
		t.Fatalf("audit entries = %+v, missing settings.update", entries)
	}
}

func TestAdminMessageSettingsRequireAdminAndValidate(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	alice, _ := newAdminUser(t, s, "alice")
	bob, _ := newAdminUser(t, s, "bob")
	if err := s.repos.Admin.AdminSetUserAdmin(ctx, alice.ID, true, nil); err != nil {
		t.Fatal(err)
	}

	if _, err := s.AdminGetServerSettings(ctx, bob.ID); !errors.Is(err, ErrAdminRequired) {
		t.Fatalf("non-admin get err = %v, want ErrAdminRequired", err)
	}
	if err := s.AdminSetServerSettings(ctx, bob.ID, 10, 10); !errors.Is(err, ErrAdminRequired) {
		t.Fatalf("non-admin set err = %v, want ErrAdminRequired", err)
	}

	for _, pair := range [][2]int{{-2, 10}, {10, -2}, {config.MaxMessageTTLSeconds + 1, 10}, {10, config.MaxMessageTTLSeconds + 1}} {
		if err := s.AdminSetServerSettings(ctx, alice.ID, pair[0], pair[1]); !errors.Is(err, ErrAdminSettingsInvalid) {
			t.Fatalf("set %v err = %v, want ErrAdminSettingsInvalid", pair, err)
		}
	}
	if stored, err := s.repos.Admin.GetServerSettings(ctx); err != nil || stored != nil {
		t.Fatalf("invalid writes persisted: %+v err=%v", stored, err)
	}

	// Boundary values are accepted.
	if err := s.AdminSetServerSettings(ctx, alice.ID, config.MaxMessageTTLSeconds, -1); err != nil {
		t.Fatal(err)
	}
}

func TestServerSettingsPersistAcrossServiceInstances(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	alice, _ := newAdminUser(t, s, "alice")
	if err := s.repos.Admin.AdminSetUserAdmin(ctx, alice.ID, true, nil); err != nil {
		t.Fatal(err)
	}
	if err := s.AdminSetServerSettings(ctx, alice.ID, 42, 0); err != nil {
		t.Fatal(err)
	}

	// A second Service over the same repositories reads the database override.
	other := NewWithRepositories(&s.repos, s.cfg, nil, nil)
	if got := other.EffectiveMessageTTLs(ctx); got.EditTTL != 42 || got.DeleteTTL != 0 {
		t.Fatalf("new service TTLs = %+v, want 42/0", got)
	}

	var row model.ServerSettings
	if err := s.testDB().First(&row).Error; err != nil {
		t.Fatal(err)
	}
	if row.UpdatedAt.IsZero() || time.Since(row.UpdatedAt) > time.Minute {
		t.Fatalf("row UpdatedAt = %v", row.UpdatedAt)
	}
	// Ensure the JSON wire shape matches the admin client contract.
	bytes, err := json.Marshal(AdminServerSettings{MessageEditTTL: 42, MessageDeleteTTL: -1})
	if err != nil {
		t.Fatal(err)
	}
	if string(bytes) != `{"messageEditTTL":42,"messageDeleteTTL":-1}` {
		t.Fatalf("json = %s", bytes)
	}
}

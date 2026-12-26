package service

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestContactAliasesStoredAndReturnedInSync(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "owner@test.local", "owner", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	peer, err := s.repos.Users.CreateUser(ctx, "peer@test.local", "peer", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	alias, err := s.SetContactAlias(ctx, owner.ID, peer.ID, "sealed-alias-blob")
	if err != nil {
		t.Fatal(err)
	}
	if alias.Ciphertext != "sealed-alias-blob" {
		t.Fatalf("ciphertext = %q", alias.Ciphertext)
	}
	rows, err := s.ListContactAliases(ctx, owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].ContactID != peer.ID {
		t.Fatalf("aliases = %+v", rows)
	}

	sync, err := s.Sync(ctx, owner.ID, time.Unix(0, 0).UTC(), "", 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(sync.ContactAliases) != 1 || sync.ContactAliases[0].Ciphertext != "sealed-alias-blob" {
		t.Fatalf("sync aliases = %+v", sync.ContactAliases)
	}
	// Another account must not see the owner's private alias blob.
	other, err := s.Sync(ctx, peer.ID, time.Unix(0, 0).UTC(), "", 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(other.ContactAliases) != 0 {
		t.Fatalf("peer saw aliases = %+v", other.ContactAliases)
	}

	if err := s.DeleteContactAlias(ctx, owner.ID, peer.ID); err != nil {
		t.Fatal(err)
	}
	rows, err = s.ListContactAliases(ctx, owner.ID)
	if err != nil || len(rows) != 0 {
		t.Fatalf("after delete rows=%+v err=%v", rows, err)
	}
}

func TestContactAliasRejectsInvalidAndUnknownContact(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "owner2@test.local", "owner2", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetContactAlias(ctx, owner.ID, "", "blob"); !errors.Is(err, ErrContactAliasInvalid) {
		t.Fatalf("empty contact err = %v", err)
	}
	if _, err := s.SetContactAlias(ctx, owner.ID, "missing:localhost:8080", "blob"); !errors.Is(err, ErrUserNotFound) {
		t.Fatalf("missing contact err = %v", err)
	}
}

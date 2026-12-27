package store

import (
	"context"
	"testing"

	"fast_chat/model"
)

func TestFederationPolicySingletonModeSwitchAndCanonicalization(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	// A fresh database defaults to open.
	p, err := s.GetFederationPolicy(ctx)
	if err != nil || p.Mode != "open" {
		t.Fatalf("default policy = %+v err=%v", p, err)
	}

	// Unknown mode fails closed.
	if PeerAllowed(model.FederationPolicy{Mode: "allownlist"}, "example.com") {
		t.Fatal("unknown mode must deny")
	}

	if err := s.SetFederationPolicy(ctx, model.FederationPolicy{
		Mode: "allowlist", Allowlist: "EVIL.com:443, example.com., example.com",
		Blocklist: "blocked.example",
	}); err != nil {
		t.Fatal(err)
	}
	p, err = s.GetFederationPolicy(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if p.Mode != "allowlist" || p.Allowlist != "evil.com,example.com" || p.Blocklist != "blocked.example" {
		t.Fatalf("stored policy = %+v", p)
	}
	if !PeerAllowed(p, "EXAMPLE.com.") {
		t.Fatal("canonical allowlist entry must match")
	}
	if PeerAllowed(p, "other.example") {
		t.Fatal("unlisted domain must be denied by allowlist")
	}

	// Switching to blocklist replaces the single row instead of keeping the
	// alphabetically first historical mode.
	if err := s.SetFederationPolicy(ctx, model.FederationPolicy{
		Mode: "blocklist", Blocklist: "EVIL.com:443, example.com.",
	}); err != nil {
		t.Fatal(err)
	}
	p, err = s.GetFederationPolicy(ctx)
	if err != nil || p.Mode != "blocklist" {
		t.Fatalf("after blocklist = %+v err=%v", p, err)
	}
	if PeerAllowed(p, "EVIL.com:443") || PeerAllowed(p, "example.com.") {
		t.Fatal("blocklist must canonicalize and deny")
	}
	if !PeerAllowed(p, "good.example") {
		t.Fatal("non-blocked domain must pass")
	}

	// Switching back to open works and uses the same singleton row.
	if err := s.SetFederationPolicy(ctx, model.FederationPolicy{Mode: "open"}); err != nil {
		t.Fatal(err)
	}
	p, err = s.GetFederationPolicy(ctx)
	if err != nil || p.Mode != "open" {
		t.Fatalf("after open = %+v err=%v", p, err)
	}
	var rows int64
	if err := s.DB().Model(&model.FederationPolicy{}).Count(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if rows != 1 {
		t.Fatalf("policy rows = %d, want 1 singleton", rows)
	}
}

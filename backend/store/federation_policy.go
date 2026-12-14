package store

import (
	"context"
	"strings"

	"fast_chat/model"
)

// GetFederationPolicy returns the configured policy, defaulting to "open"
// when no row exists yet.
func (s *Store) GetFederationPolicy(ctx context.Context) model.FederationPolicy {
	var p model.FederationPolicy
	if err := s.db.WithContext(ctx).First(&p).Error; err != nil {
		return model.FederationPolicy{Mode: "open"}
	}

	return p
}

// SetFederationPolicy upserts the single policy row.
func (s *Store) SetFederationPolicy(ctx context.Context, p model.FederationPolicy) error {
	return s.db.WithContext(ctx).Save(&p).Error
}

// PeerAllowed reports whether domain may federate under the given policy.
func PeerAllowed(p model.FederationPolicy, domain string) bool {
	switch p.Mode {
	case "allowlist":
		return containsDomain(p.Allowlist, domain)
	case "blocklist":
		return !containsDomain(p.Blocklist, domain)
	default:
		return true
	}
}

func containsDomain(list, domain string) bool {
	for d := range strings.SplitSeq(list, ",") {
		if strings.TrimSpace(d) == domain {
			return true
		}
	}

	return false
}

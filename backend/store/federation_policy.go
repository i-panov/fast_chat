package store

import (
	"context"
	"errors"
	"strings"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"fast_chat/internal/feddomain"
	"fast_chat/model"
)

const federationPolicyID = 1

// GetFederationPolicy returns the singleton policy row. A fresh database (or
// a row deleted out of band) keeps the historical default "open" without
// hiding storage failures: callers that must fail closed receive the error.
func (s *Store) GetFederationPolicy(ctx context.Context) (model.FederationPolicy, error) {
	var policy model.FederationPolicy
	err := s.db.WithContext(ctx).Where("id = ?", federationPolicyID).First(&policy).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return model.FederationPolicy{ID: federationPolicyID, Mode: "open"}, nil
	}
	if err != nil {
		return model.FederationPolicy{}, err
	}
	return policy, nil
}

// SetFederationPolicy upserts the fixed singleton row (id = 1). The old
// mode-keyed table inserted a new row on every mode change, so reads kept
// returning the alphabetically smallest historical mode.
//
//nolint:gocritic // policy is a value object passed through the repo contract
func (s *Store) SetFederationPolicy(ctx context.Context, p model.FederationPolicy) error {
	p.ID = federationPolicyID
	p.Mode = strings.ToLower(strings.TrimSpace(p.Mode))
	p.Allowlist = feddomain.NormalizeList(p.Allowlist)
	p.Blocklist = feddomain.NormalizeList(p.Blocklist)
	return s.db.WithContext(ctx).Clauses(clause.OnConflict{UpdateAll: true}).Create(&p).Error
}

// PeerAllowed reports whether domain may federate under the given policy.
// Inputs and persisted list entries are canonicalized before comparison so
// case, a trailing dot or an explicit :443 cannot bypass a blocklist. An
// unknown mode fails closed.
//
//nolint:gocritic // policy is a value object passed through the repo contract
func PeerAllowed(policy model.FederationPolicy, domain string) bool {
	domain = feddomain.Normalize(domain)
	if domain == "" {
		return false
	}
	switch strings.ToLower(strings.TrimSpace(policy.Mode)) {
	case "open":
		return true
	case "allowlist":
		return containsDomain(policy.Allowlist, domain)
	case "blocklist":
		return !containsDomain(policy.Blocklist, domain)
	default:
		return false
	}
}

func containsDomain(list, domain string) bool {
	for d := range strings.SplitSeq(list, ",") {
		if feddomain.Normalize(d) == domain {
			return true
		}
	}

	return false
}

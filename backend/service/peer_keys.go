package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"fast_chat/federation"
	"fast_chat/internal/feddomain"
	"fast_chat/model"
	"fast_chat/store"
	"fast_chat/store/repository"
)

var ErrFederationPolicyInvalid = errors.New("invalid federation policy")

// AdminListPeerKeys returns all pinned peer keys (admin only).
func (s *Service) AdminListPeerKeys(ctx context.Context, actorID string) ([]model.PeerKey, error) {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return nil, err
	}

	return s.repos.Federation.ListPeerKeys(ctx)
}

// AdminRotatePeerKey replaces the pinned key for a domain (admin only, audited).
func (s *Service) AdminRotatePeerKey(ctx context.Context, actorID, domain, publicKey string) error {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return err
	}

	domain = feddomain.Normalize(domain)
	if domain == "" {
		return fmt.Errorf("%w: empty domain", ErrFederationPolicyInvalid)
	}
	if !federation.ValidPublicKeyPEM(publicKey) {
		return fmt.Errorf("%w: peer public key is not a valid RSA PEM key", ErrFederationPolicyInvalid)
	}
	if err := s.repos.Federation.SetPeerKey(ctx, domain, publicKey); err != nil {
		return err
	}

	if entry := auditEntry(ctx, actorID, "rotate_peer_key", "peer", domain, "rotated"); entry != nil {
		_ = s.repos.Admin.AddAdminAudit(ctx, entry) //nolint:errcheck // audit write is best-effort
	}

	return nil
}

// AdminDeletePeerKey removes a pin (admin only, audited).
func (s *Service) AdminDeletePeerKey(ctx context.Context, actorID, domain string) error {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return err
	}

	domain = feddomain.Normalize(domain)
	if domain == "" {
		return fmt.Errorf("%w: empty domain", ErrFederationPolicyInvalid)
	}
	if err := s.repos.Federation.DeletePeerKey(ctx, domain); err != nil {
		return err
	}

	if entry := auditEntry(ctx, actorID, "delete_peer_key", "peer", domain, "deleted"); entry != nil {
		_ = s.repos.Admin.AddAdminAudit(ctx, entry) //nolint:errcheck // audit write is best-effort
	}

	return nil
}

// federationStore adapts the federation repository to federation.Store.
type federationStore struct {
	repos repository.FederationRepository
}

func (a federationStore) GetPeerKey(domain string) (string, bool) {
	pk, err := a.repos.GetPeerKeyE(context.Background(), domain)
	if err != nil {
		log().Warn("failed to read pinned peer key", "domain", domain, "err", err)
		return "", false
	}
	if pk == nil {
		return "", false
	}

	return pk.PublicKey, true
}

func (a federationStore) SetPeerKey(domain, publicKey string) error {
	return a.repos.SetPeerKey(context.Background(), domain, publicKey)
}

// FederationStore adapts the federation repository to federation.Store.
//
//nolint:ireturn // factory returns the federation.Store interface by design
func FederationStore(repos repository.FederationRepository) federation.Store {
	return federationStore{repos: repos}
}

// AdminGetFederationPolicy returns the current federation policy.
func (s *Service) AdminGetFederationPolicy(ctx context.Context, actorID string) (model.FederationPolicy, error) {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return model.FederationPolicy{}, err
	}

	return s.repos.Federation.GetFederationPolicy(ctx)
}

// AdminSetFederationPolicy updates the federation policy (admin only, audited).
//
//nolint:gocritic // policy is a value object passed through the repo contract
func (s *Service) AdminSetFederationPolicy(ctx context.Context, actorID string, policy model.FederationPolicy) error {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return err
	}

	policy.Mode = strings.ToLower(strings.TrimSpace(policy.Mode))
	switch policy.Mode {
	case "open", "allowlist", "blocklist":
	default:
		return fmt.Errorf("%w: unknown mode %q", ErrFederationPolicyInvalid, policy.Mode)
	}
	policy.Allowlist = feddomain.NormalizeList(policy.Allowlist)
	policy.Blocklist = feddomain.NormalizeList(policy.Blocklist)
	policy.UpdatedAt = time.Now().UTC()
	if err := s.repos.Federation.SetFederationPolicy(ctx, policy); err != nil {
		return err
	}
	s.fedPolicyMu.Lock()
	s.fedPolicy = &policy
	s.fedPolicyAt = time.Now()
	s.fedPolicyMu.Unlock()

	if entry := auditEntry(ctx, actorID, "set_federation_policy", "federation", "policy", policy.Mode); entry != nil {
		_ = s.repos.Admin.AddAdminAudit(ctx, entry) //nolint:errcheck // audit write is best-effort
	}

	return nil
}

const federationPolicyCacheTTL = 2 * time.Second

// FederationPolicyAllowed exposes the policy check to the federation manager.
func (s *Service) FederationPolicyAllowed(domain string) bool {
	now := time.Now()
	s.fedPolicyMu.RLock()
	if s.fedPolicy != nil && now.Sub(s.fedPolicyAt) < federationPolicyCacheTTL {
		cached := *s.fedPolicy
		s.fedPolicyMu.RUnlock()
		return store.PeerAllowed(cached, domain)
	}
	s.fedPolicyMu.RUnlock()

	policy, err := s.repos.Federation.GetFederationPolicy(context.Background())
	if err != nil {
		log().Warn("federation policy could not be read, denying peer", "domain", domain, "err", err)
		return false
	}
	s.fedPolicyMu.Lock()
	s.fedPolicy = &policy
	s.fedPolicyAt = time.Now()
	s.fedPolicyMu.Unlock()
	return store.PeerAllowed(policy, domain)
}

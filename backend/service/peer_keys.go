package service

import (
	"context"
	"time"

	"fast_chat/federation"
	"fast_chat/model"
	"fast_chat/store"
	"fast_chat/store/repository"
)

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
	pk, ok := a.repos.GetPeerKey(context.Background(), domain)
	if !ok {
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

	return s.repos.Federation.GetFederationPolicy(ctx), nil
}

// AdminSetFederationPolicy updates the federation policy (admin only, audited).
func (s *Service) AdminSetFederationPolicy(ctx context.Context, actorID string, policy model.FederationPolicy) error {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return err
	}

	policy.UpdatedAt = time.Now().UTC()
	if err := s.repos.Federation.SetFederationPolicy(ctx, policy); err != nil {
		return err
	}

	if entry := auditEntry(ctx, actorID, "set_federation_policy", "federation", "policy", policy.Mode); entry != nil {
		_ = s.repos.Admin.AddAdminAudit(ctx, entry) //nolint:errcheck // audit write is best-effort
	}

	return nil
}

// FederationPolicyAllowed exposes the policy check to the federation manager.
func (s *Service) FederationPolicyAllowed(domain string) bool {
	return store.PeerAllowed(s.repos.Federation.GetFederationPolicy(context.Background()), domain)
}

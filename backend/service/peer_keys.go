package service

import (
	"context"
	"time"

	"fast_chat/federation"
	"fast_chat/model"
	"fast_chat/store"
)

// AdminListPeerKeys returns all pinned peer keys (admin only).
func (s *Service) AdminListPeerKeys(ctx context.Context, actorID string) ([]model.PeerKey, error) {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return nil, err
	}

	return s.store.ListPeerKeys(ctx)
}

// AdminRotatePeerKey replaces the pinned key for a domain (admin only, audited).
func (s *Service) AdminRotatePeerKey(ctx context.Context, actorID, domain, publicKey string) error {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return err
	}

	if err := s.store.SetPeerKey(ctx, domain, publicKey); err != nil {
		return err
	}

	if entry := auditEntry(ctx, actorID, "rotate_peer_key", "peer", domain, "rotated"); entry != nil {
		_ = s.store.AddAdminAudit(ctx, entry) //nolint:errcheck // audit write is best-effort
	}

	return nil
}

// AdminDeletePeerKey removes a pin (admin only, audited).
func (s *Service) AdminDeletePeerKey(ctx context.Context, actorID, domain string) error {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return err
	}

	if err := s.store.DeletePeerKey(ctx, domain); err != nil {
		return err
	}

	if entry := auditEntry(ctx, actorID, "delete_peer_key", "peer", domain, "deleted"); entry != nil {
		_ = s.store.AddAdminAudit(ctx, entry) //nolint:errcheck // audit write is best-effort
	}

	return nil
}

// federationStore adapts store.Store to federation.Store.
type federationStore struct {
	store *store.Store
}

func (a federationStore) GetPeerKey(domain string) (string, bool) {
	pk, ok := a.store.GetPeerKey(context.Background(), domain)
	if !ok {
		return "", false
	}

	return pk.PublicKey, true
}

func (a federationStore) SetPeerKey(domain, publicKey string) error {
	return a.store.SetPeerKey(context.Background(), domain, publicKey)
}

// FederationStore adapts a store.Store to federation.Store.
//
//nolint:ireturn // factory returns the federation.Store interface by design
func FederationStore(s *store.Store) federation.Store {
	return federationStore{store: s}
}

// AdminGetFederationPolicy returns the current federation policy.
func (s *Service) AdminGetFederationPolicy(ctx context.Context, actorID string) (model.FederationPolicy, error) {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return model.FederationPolicy{}, err
	}

	return s.store.GetFederationPolicy(ctx), nil
}

// AdminSetFederationPolicy updates the federation policy (admin only, audited).
func (s *Service) AdminSetFederationPolicy(ctx context.Context, actorID string, policy model.FederationPolicy) error {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return err
	}

	policy.UpdatedAt = time.Now().UTC()
	if err := s.store.SetFederationPolicy(ctx, policy); err != nil {
		return err
	}

	if entry := auditEntry(ctx, actorID, "set_federation_policy", "federation", "policy", policy.Mode); entry != nil {
		_ = s.store.AddAdminAudit(ctx, entry) //nolint:errcheck // audit write is best-effort
	}

	return nil
}

// FederationPolicyAllowed exposes the policy check to the federation manager.
func (s *Service) FederationPolicyAllowed(domain string) bool {
	return store.PeerAllowed(s.store.GetFederationPolicy(context.Background()), domain)
}

package model

import "time"

// ChannelKey is one version of an E2EE channel's signing and encryption key.
// The public halves are visible to every channel member; Envelopes holds the
// private halves sealed for the channel admins only. The server stores the
// envelopes as opaque JSON and never sees the private key material.
type ChannelKey struct {
	ChatID  string `gorm:"primaryKey" json:"chatId"`
	Version int    `gorm:"primaryKey" json:"version"`
	// SignPublicKey is the Ed25519 key that signs channel posts.
	SignPublicKey string `gorm:"not null" json:"signPublicKey"`
	// BoxPublicKey is the X25519 key used to identify the channel key version;
	// post message keys are sealed to every subscriber's own key instead.
	BoxPublicKey string `gorm:"not null" json:"boxPublicKey"`
	// Envelopes is a JSON array of sealed private-key envelopes, one per admin:
	// {"keyId","keyVersion","box"}.
	Envelopes string `gorm:"not null" json:"envelopes,omitempty"`
	// CreatedBy is the admin account that published this key version.
	CreatedBy string `gorm:"not null" json:"createdBy"`
	// PublisherKey and PublisherIdentity* authenticate the published key to
	// the other admins that open its envelopes.
	PublisherKey         string    `gorm:"not null;default:''" json:"publisherKey,omitempty"`
	PublisherIdentityKey string    `gorm:"not null;default:''" json:"publisherIdentityKey,omitempty"`
	PublisherIdentitySig string    `gorm:"not null;default:''" json:"publisherIdentitySig,omitempty"`
	CreatedAt            time.Time `gorm:"not null"            json:"createdAt"`
}

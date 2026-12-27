package service

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
)

// PublicKeyLen is the X25519 key size in bytes (libsodium
// crypto_box_PUBLICKEYBYTES).
const PublicKeyLen = 32

// ErrInvalidPublicKey is returned when a public key cannot be decoded or has
// the wrong length.
var ErrInvalidPublicKey = errors.New("invalid public key")

// DecodePublicKey accepts any common base64 variant and returns the raw key.
// The frontend encodes keys with libsodium, whose default is URLSAFE_NO_PADDING
// ("-" and "_" instead of "+" and "/", no padding); standard variants are
// accepted too for robustness. The key must decode to exactly PublicKeyLen bytes.
func DecodePublicKey(key string) ([]byte, error) {
	encodings := []*base64.Encoding{
		base64.RawURLEncoding,
		base64.URLEncoding,
		base64.RawStdEncoding,
		base64.StdEncoding,
	}

	for _, enc := range encodings {
		raw, err := enc.DecodeString(key)
		if err == nil && len(raw) == PublicKeyLen {
			return raw, nil
		}
	}

	return nil, ErrInvalidPublicKey
}

// KeyVersionFor derives a short fingerprint from the public key so clients can
// detect a changed key and refresh their cache.
func KeyVersionFor(publicKey string) string {
	sum := sha256.Sum256([]byte(publicKey))

	return hex.EncodeToString(sum[:6])
}

// ValidateAccountKeySignature verifies the optional Ed25519 identity signature
// over "account-key:<version>|<publicKey>" (senderBindingMessage format). An
// empty signature is allowed for legacy clients; clients that receive a
// signature verify it against the pinned identity key.
func ValidateAccountKeySignature(publicKey, identityPublicKey, signature string, version int) error {
	if signature == "" {
		return nil
	}
	if publicKey == "" || identityPublicKey == "" {
		return ErrInvalidPublicKey
	}
	identityRaw, err := DecodePublicKey(identityPublicKey)
	if err != nil {
		return ErrInvalidPublicKey
	}
	sigRaw, err := decodeBase64Flexible(signature)
	if err != nil || len(sigRaw) != ed25519.SignatureSize {
		return fmt.Errorf("%w: invalid key identity signature", ErrInvalidPublicKey)
	}
	msg := fmt.Sprintf("account-key:%d|%s", max(version, 1), publicKey)
	if !ed25519.Verify(ed25519.PublicKey(identityRaw), []byte(msg), sigRaw) {
		return fmt.Errorf("%w: key identity signature mismatch", ErrInvalidPublicKey)
	}
	return nil
}

func decodeBase64Flexible(value string) ([]byte, error) {
	for _, enc := range []*base64.Encoding{
		base64.RawURLEncoding, base64.URLEncoding, base64.RawStdEncoding, base64.StdEncoding,
	} {
		if raw, err := enc.DecodeString(value); err == nil {
			return raw, nil
		}
	}
	return nil, ErrInvalidPublicKey
}

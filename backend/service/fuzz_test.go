package service

import (
	"bytes"
	"encoding/base64"
	"errors"
	"testing"
)

// v3EnvelopeSeed builds a structurally valid v3 payload: fixed bytes of the
// exact sizes the validator expects (X25519 key, Ed25519 key and signature,
// XChaCha20 nonce, crypto_box_easy box). The content never matters to the
// server — it validates shape only — so a deterministic envelope is enough to
// keep the happy path inside the seed corpus.
func v3EnvelopeSeed() string {
	encode := func(size int, fill byte) string {
		return base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{fill}, size))
	}

	nonce := encode(xchachaNonceLen, 1)
	payload := `{"v":3` +
		`,"nonce":"` + nonce + `"` +
		`,"senderKey":"` + encode(x25519KeyLen, 3) + `"` +
		`,"identityKey":"` + encode(ed25519KeyLen, 4) + `"` +
		`,"identitySig":"` + encode(ed25519SigLen, 5) + `"` +
		`,"envelopes":[{"keyId":"u1","keyVersion":1,"box":"` +
		encode(easyBoxLen, 2) + `","nonce":"` + nonce + `"}]}`

	return payload
}

// FuzzValidateEncryptedPayload pins the envelope validator, which is the only
// gate between a client and the stored E2E payload. The invariants are
// contract-level, not implementation-level:
//
//   - it never panics, whatever bytes arrive as the payload;
//   - a plaintext message is always accepted (encrypted=false means "no
//     envelope", and that is not this layer's business);
//   - an encrypted message fails fast with one of the documented sentinels:
//     transport maps these to HTTP statuses, so an unknown error would become
//     a 500 instead of a 400;
//   - a payload over the cap is rejected as too large before any parsing.
//
// The payload is a string, not bytes: the wire field is JSON text, so invalid
// UTF-8 reaches this function exactly as the fuzzer produces it.
func FuzzValidateEncryptedPayload(f *testing.F) {
	valid := v3EnvelopeSeed()

	f.Add(false, "")
	f.Add(false, "not json at all")
	f.Add(true, "")
	f.Add(true, valid)
	f.Add(true, "{}")
	f.Add(true, `{"v":3}`)
	f.Add(true, `{"v":1,"nonce":"","envelopes":[]}`)
	f.Add(true, `{"v":3,"nonce":"AAAA","senderKey":"AAAA","identityKey":"AAAA","identitySig":"AAAA","envelopes":[]}`)
	f.Add(true, valid[:len(valid)/2])
	f.Add(true, `{"v":3,"envelopes":[{"keyId":"","keyVersion":0,"box":"","nonce":""}]}`)
	f.Add(true, string(bytes.Repeat([]byte("a"), MaxEncryptedPayloadLen+1)))

	sentinels := []error{
		ErrMissingEncryptedPayload,
		ErrEncryptedPayloadTooLarge,
		ErrInvalidEncryptedPayload,
		ErrUnsupportedPayloadVersion,
		ErrInvalidNonce,
		ErrMissingEnvelopes,
		ErrEmptyKeyID,
		ErrInvalidBox,
	}

	f.Fuzz(func(t *testing.T, encrypted bool, payload string) {
		err := ValidateEncryptedPayload(encrypted, payload)

		if !encrypted {
			if err != nil {
				t.Fatalf("ValidateEncryptedPayload(false, %q) = %v, want nil", payload, err)
			}

			return
		}

		if payload == "" {
			if !errors.Is(err, ErrMissingEncryptedPayload) {
				t.Fatalf("ValidateEncryptedPayload(true, \"\") = %v, want %v", err, ErrMissingEncryptedPayload)
			}

			return
		}

		if len(payload) > MaxEncryptedPayloadLen {
			if !errors.Is(err, ErrEncryptedPayloadTooLarge) {
				t.Fatalf("ValidateEncryptedPayload(true, len=%d) = %v, want %v",
					len(payload), err, ErrEncryptedPayloadTooLarge)
			}

			return
		}

		if err == nil {
			return
		}

		for _, sentinel := range sentinels {
			if errors.Is(err, sentinel) {
				return
			}
		}

		t.Fatalf("ValidateEncryptedPayload(true, len=%d) = %v, which is not a documented sentinel", len(payload), err)
	})
}

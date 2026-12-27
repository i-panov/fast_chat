package push

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"testing"
)

func TestSignPayloadEnvelope(t *testing.T) {
	key := make([]byte, 32)
	for i := range key {
		key[i] = byte(i + 1)
	}
	secret := base64.RawURLEncoding.EncodeToString(key)
	payload := []byte(`{"title":"hello","tag":"m-1"}`)

	signed, err := SignPayload(payload, secret)
	if err != nil {
		t.Fatalf("SignPayload: %v", err)
	}
	var envelope struct {
		Payload   string `json:"payload"`
		Signature string `json:"signature"`
	}
	if err := json.Unmarshal(signed, &envelope); err != nil {
		t.Fatalf("unmarshal envelope: %v", err)
	}
	raw, err := base64.RawURLEncoding.DecodeString(envelope.Payload)
	if err != nil {
		t.Fatalf("decode payload: %v", err)
	}
	if !bytes.Equal(raw, payload) {
		t.Fatalf("payload = %q, want %q", raw, payload)
	}
	signature, err := base64.RawURLEncoding.DecodeString(envelope.Signature)
	if err != nil {
		t.Fatalf("decode signature: %v", err)
	}
	mac := hmac.New(sha256.New, key)
	mac.Write(raw)
	if !hmac.Equal(mac.Sum(nil), signature) {
		t.Fatal("signature does not verify")
	}

	// Legacy subscriptions without a secret keep the plain payload.
	plain, err := SignPayload(payload, "")
	if err != nil {
		t.Fatalf("SignPayload without secret: %v", err)
	}
	if !bytes.Equal(plain, payload) {
		t.Fatalf("unsigned payload = %q", plain)
	}
	if _, err := DecodePayloadSecret("short"); err == nil {
		t.Fatal("invalid payload secret accepted")
	}
	if _, err := SignPayload(payload, "short"); err == nil {
		t.Fatal("SignPayload accepted an invalid secret")
	}
}

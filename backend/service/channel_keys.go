package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"fast_chat/model"
	"fast_chat/sse"
	"fast_chat/store"
)

// Channel key errors. Keys exist only for E2EE channels and are rotated by an
// admin whenever the admin roster changes.
var (
	ErrChannelKeyUnsupported = errors.New("channel keys are only used for encrypted channels")
	ErrInvalidChannelKey     = errors.New("invalid channel key payload")
	ErrChannelKeyStale       = store.ErrChannelKeyStale
	ErrChannelKeyNotFound    = errors.New("channel key not found")
	// ErrChannelPayloadRequired rejects legacy v3 posts in an E2EE channel:
	// new posts must use the anonymous v4 format signed by the channel key.
	ErrChannelPayloadRequired = errors.New("encrypted channel requires a v4 channel payload")
)

const (
	eventChannelKeyUpdated  = "channel_key_updated"
	maxChannelKeyEnvelopes  = MaxEncryptedPayloadLen
	channelKeyEnvelopeMin   = 48 // crypto_box_seal overhead
	channelKeyVersionMax    = 1_000_000
	channelKeyEd25519SigLen = ed25519SigLen
)

// ChannelKeyEnvelope is one sealed copy of the channel key material. The server
// treats box as opaque: it only checks the shape and the envelope recipients.
type ChannelKeyEnvelope struct {
	KeyID      string `json:"keyId"`
	KeyVersion int    `json:"keyVersion"`
	Box        string `json:"box"`
}

// ChannelKeyInput is the publication payload for a new channel key version.
type ChannelKeyInput struct {
	Version              int                  `json:"version"`
	SignPublicKey        string               `json:"signPublicKey"`
	BoxPublicKey         string               `json:"boxPublicKey"`
	Envelopes            []ChannelKeyEnvelope `json:"envelopes"`
	PublisherKey         string               `json:"publisherKey"`
	PublisherIdentityKey string               `json:"publisherIdentityKey"`
	PublisherIdentitySig string               `json:"publisherIdentitySig"`
}

// ChannelKeyView is a key version as exposed to clients. Subscribers receive
// only the public halves; the opaque envelopes are included for admins only.
type ChannelKeyView struct {
	ChatID               string               `json:"chatId"`
	Version              int                  `json:"version"`
	SignPublicKey        string               `json:"signPublicKey"`
	BoxPublicKey         string               `json:"boxPublicKey"`
	Envelopes            []ChannelKeyEnvelope `json:"envelopes,omitempty"`
	CreatedBy            string               `json:"createdBy,omitempty"`
	PublisherKey         string               `json:"publisherKey,omitempty"`
	PublisherIdentityKey string               `json:"publisherIdentityKey,omitempty"`
	PublisherIdentitySig string               `json:"publisherIdentitySig,omitempty"`
	CreatedAt            time.Time            `json:"createdAt"`
}

type channelKeyEvent struct {
	ChatID        string `json:"chatId"`
	Version       int    `json:"version"`
	SignPublicKey string `json:"signPublicKey"`
	BoxPublicKey  string `json:"boxPublicKey"`
}

// PutChannelKey publishes a new channel key version. Only the channel owner
// and admins may publish; every envelope recipient must be an admin too, so a
// malicious admin cannot hand the channel private key to a subscriber.
func (s *Service) PutChannelKey(ctx context.Context, actorID, chatID string, input *ChannelKeyInput) error {
	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return err
	}
	if chat == nil {
		return ErrChatNotFound
	}
	if chat.Type != chatTypeChannel {
		return ErrNotChannel
	}
	if chat.EncryptionMode != ChannelModeE2EE {
		return ErrChannelKeyUnsupported
	}
	if !CanPost(chat, actorID) {
		return ErrChannelRoleForbidden
	}
	if err := validateChannelKeyInput(chat, input); err != nil {
		return err
	}

	envelopes, err := json.Marshal(input.Envelopes)
	if err != nil {
		return ErrInvalidChannelKey
	}

	if err := s.repos.ChannelKeys.PutChannelKey(ctx, &model.ChannelKey{
		ChatID:               chatID,
		Version:              input.Version,
		SignPublicKey:        input.SignPublicKey,
		BoxPublicKey:         input.BoxPublicKey,
		Envelopes:            string(envelopes),
		CreatedBy:            actorID,
		PublisherKey:         input.PublisherKey,
		PublisherIdentityKey: input.PublisherIdentityKey,
		PublisherIdentitySig: input.PublisherIdentitySig,
		CreatedAt:            time.Now().UTC(),
	}); err != nil {
		return err
	}
	if chat.KeyRotationRequired {
		if err := s.repos.Chats.SetChannelKeyRotationRequired(ctx, chatID, false); err != nil {
			log().Warn("failed to clear channel key rotation flag", "chatID", chatID, "err", err)
		}
	}

	event := channelKeyEvent{
		ChatID:        chatID,
		Version:       input.Version,
		SignPublicKey: input.SignPublicKey,
		BoxPublicKey:  input.BoxPublicKey,
	}
	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChannelKeyUpdated, Data: event})
	}

	return nil
}

// ChannelKeys returns every key version of a channel to one of its members.
// Subscribers get only the public halves; admins get the envelopes too so they
// can open the private channel signing key.
func (s *Service) ChannelKeys(ctx context.Context, viewerID, chatID string) ([]ChannelKeyView, error) {
	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if chat == nil {
		return nil, ErrChatNotFound
	}
	if chat.Type != chatTypeChannel {
		return nil, ErrNotChannel
	}
	if !IsMember(chat, viewerID) {
		return nil, ErrNotParticipant
	}

	rows, err := s.repos.ChannelKeys.ChannelKeys(ctx, chatID)
	if err != nil {
		return nil, err
	}

	admin := CanPost(chat, viewerID)
	out := make([]ChannelKeyView, 0, len(rows))
	for i := range rows {
		row := &rows[i]
		view := ChannelKeyView{
			ChatID:        chatID,
			Version:       row.Version,
			SignPublicKey: row.SignPublicKey,
			BoxPublicKey:  row.BoxPublicKey,
			CreatedAt:     row.CreatedAt,
		}
		if admin {
			// Subscribers must not learn which admin rotated the key: that
			// would deanonymise the author of the next anonymous post.
			view.CreatedBy = row.CreatedBy
			view.PublisherKey = row.PublisherKey
			view.PublisherIdentityKey = row.PublisherIdentityKey
			view.PublisherIdentitySig = row.PublisherIdentitySig
			envelopes, err := parseChannelEnvelopes(row.Envelopes)
			if err != nil {
				return nil, err
			}
			view.Envelopes = envelopes
		}
		out = append(out, view)
	}

	return out, nil
}

func parseChannelEnvelopes(raw string) ([]ChannelKeyEnvelope, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	var envelopes []ChannelKeyEnvelope
	if err := json.Unmarshal([]byte(raw), &envelopes); err != nil {
		return nil, ErrInvalidChannelKey
	}

	return envelopes, nil
}

func validateChannelKeyInput(chat *model.Chat, input *ChannelKeyInput) error {
	if input.Version < 1 || input.Version > channelKeyVersionMax {
		return ErrInvalidChannelKey
	}
	if !validKeyField(input.SignPublicKey, ed25519KeyLen) ||
		!validKeyField(input.BoxPublicKey, x25519KeyLen) ||
		!validKeyField(input.PublisherKey, x25519KeyLen) ||
		!validKeyField(input.PublisherIdentityKey, ed25519KeyLen) ||
		!validKeyField(input.PublisherIdentitySig, channelKeyEd25519SigLen) {

		return ErrInvalidChannelKey
	}
	if len(input.Envelopes) == 0 {
		return ErrInvalidChannelKey
	}

	seen := make(map[string]struct{}, len(input.Envelopes))
	for _, envelope := range input.Envelopes {
		if envelope.KeyID == "" || envelope.KeyVersion < 1 {
			return ErrInvalidChannelKey
		}
		if _, dup := seen[envelope.KeyID]; dup {
			return ErrInvalidChannelKey
		}
		seen[envelope.KeyID] = struct{}{}
		if !CanPost(chat, envelope.KeyID) ||
			!validSealedBoxField(envelope.Box, channelKeyEnvelopeMin) {

			return ErrInvalidChannelKey
		}
	}
	raw, err := json.Marshal(input.Envelopes)
	if err != nil || len(raw) > maxChannelKeyEnvelopes {
		return ErrInvalidChannelKey
	}

	return nil
}

func validKeyField(value string, want int) bool {
	raw, err := decodeEncryptedBase64(value)
	return err == nil && len(raw) == want
}

func validSealedBoxField(value string, minLen int) bool {
	raw, err := decodeEncryptedBase64(value)
	return err == nil && len(raw) >= minLen
}

// validateChannelMessagePayload enforces the v4 channel post format on send
// and edit. It checks the shape, that the post uses the currently published
// channel key, and that content envelopes go to members while author envelopes
// go only to admins. It does not verify cryptography (clients do).
func (s *Service) validateChannelMessagePayload(ctx context.Context, chat *model.Chat, encrypted bool, payload string) error {
	if chat == nil || chat.Type != chatTypeChannel {
		return nil
	}
	if chat.EncryptionMode == ChannelModeServer {
		if encrypted {
			return ErrChannelPlaintextRequired
		}
		return nil
	}
	if chat.EncryptionMode != ChannelModeE2EE {
		return nil
	}
	if !encrypted || payload == "" {
		return ErrMissingEncryptedPayload
	}

	var data struct {
		V                 int                  `json:"v"`
		ChannelKeyVersion int                  `json:"channelKeyVersion"`
		ChannelSignKey    string               `json:"channelSignKey"`
		ChannelBoxKey     string               `json:"channelBoxKey"`
		Envelopes         []ChannelKeyEnvelope `json:"envelopes"`
		AuthorEnvelopes   []ChannelKeyEnvelope `json:"authorEnvelopes"`
	}
	if err := json.Unmarshal([]byte(payload), &data); err != nil {
		return ErrInvalidEncryptedPayload
	}
	if data.V != 4 {
		return ErrChannelPayloadRequired
	}

	if chat.KeyRotationRequired {
		return ErrChannelKeyStale
	}
	latest, err := s.repos.ChannelKeys.LatestChannelKeyE(ctx, chat.ID)
	if err != nil {
		return err
	}
	if latest == nil {
		return ErrChannelKeyNotFound
	}
	if data.ChannelKeyVersion != latest.Version {
		return ErrChannelKeyStale
	}

	signKey, err := decodeEncryptedBase64(data.ChannelSignKey)
	if err != nil || len(signKey) != ed25519KeyLen {
		return ErrInvalidEncryptedPayload
	}
	storedSignKey, err := decodeEncryptedBase64(latest.SignPublicKey)
	if err != nil || !bytes.Equal(signKey, storedSignKey) {
		return ErrInvalidEncryptedPayload
	}
	boxKey, err := decodeEncryptedBase64(data.ChannelBoxKey)
	if err != nil || len(boxKey) != x25519KeyLen {
		return ErrInvalidEncryptedPayload
	}
	storedBoxKey, err := decodeEncryptedBase64(latest.BoxPublicKey)
	if err != nil || !bytes.Equal(boxKey, storedBoxKey) {
		return ErrInvalidEncryptedPayload
	}

	if err := validateChannelPostEnvelopes(chat, data.Envelopes, IsMember, ErrMissingEnvelopes); err != nil {
		return err
	}

	return validateChannelPostEnvelopes(chat, data.AuthorEnvelopes, CanPost, ErrMissingAuthorEnvelopes)
}

func validateChannelPostEnvelopes(
	chat *model.Chat,
	envelopes []ChannelKeyEnvelope,
	allowed func(*model.Chat, string) bool,
	missingErr error,
) error {

	if len(envelopes) == 0 {
		return missingErr
	}
	for _, envelope := range envelopes {
		if envelope.KeyID == "" {
			return ErrEmptyKeyID
		}
		if !allowed(chat, envelope.KeyID) {
			return ErrInvalidEncryptedPayload
		}
		if !validSealedBoxField(envelope.Box, channelKeyEnvelopeMin) {
			return ErrInvalidBox
		}
	}

	return nil
}

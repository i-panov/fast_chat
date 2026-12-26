package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"fast_chat/store"
)

func channelTestKeyBytes(fill byte, size int) string {
	return base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{fill}, size))
}

//nolint:gocritic // test fixture helper keeps call sites compact
func putChannelKeyTest(ctx context.Context, t *testing.T, svc *Service, actorID, chatID string, input ChannelKeyInput) error {
	t.Helper()
	return svc.PutChannelKey(ctx, actorID, chatID, &input)
}

func mustJSON(t *testing.T, value any) string {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	return string(raw)
}

func channelTestKeyInput(version int, recipients ...string) ChannelKeyInput {
	envelopes := make([]ChannelKeyEnvelope, 0, len(recipients))
	for _, id := range recipients {
		envelopes = append(envelopes, ChannelKeyEnvelope{
			KeyID:      id,
			KeyVersion: 1,
			Box:        channelTestKeyBytes(0x33, 80),
		})
	}

	return ChannelKeyInput{
		Version:              version,
		SignPublicKey:        channelTestKeyBytes(0x11, ed25519KeyLen),
		BoxPublicKey:         channelTestKeyBytes(0x22, x25519KeyLen),
		Envelopes:            envelopes,
		PublisherKey:         channelTestKeyBytes(0x44, x25519KeyLen),
		PublisherIdentityKey: channelTestKeyBytes(0x55, ed25519KeyLen),
		PublisherIdentitySig: channelTestKeyBytes(0x66, ed25519SigLen),
	}
}

type channelKeyTestEnv struct {
	svc        *Service
	ctx        context.Context
	chatID     string
	ownerID    string
	adminID    string
	subscriber string
}

func setupChannelKeyTest(t *testing.T) channelKeyTestEnv {
	t.Helper()
	svc := newTestService(t)
	ctx := context.Background()

	owner, err := svc.repos.Users.CreateUser(ctx, "owner@example.com", "chan-owner", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatalf("create owner: %v", err)
	}
	admin, err := svc.repos.Users.CreateUser(ctx, "admin@example.com", "chan-admin", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatalf("create admin: %v", err)
	}
	subscriber, err := svc.repos.Users.CreateUser(ctx, "sub@example.com", "chan-sub", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatalf("create subscriber: %v", err)
	}

	chat, err := svc.repos.Chats.CreateChannel(ctx, "Secret", owner.ID, "", ChannelModeE2EE, "")
	if err != nil {
		t.Fatalf("create channel: %v", err)
	}
	if err := svc.repos.Chats.AddChatMember(ctx, chat.ID, admin.ID, 0); err != nil {
		t.Fatalf("add admin: %v", err)
	}
	if err := svc.repos.Chats.SetMemberRole(ctx, chat.ID, admin.ID, store.RoleAdmin); err != nil {
		t.Fatalf("promote admin: %v", err)
	}
	if err := svc.repos.Chats.AddChatMember(ctx, chat.ID, subscriber.ID, 0); err != nil {
		t.Fatalf("add subscriber: %v", err)
	}
	if err := svc.repos.Chats.SetMemberRole(ctx, chat.ID, subscriber.ID, store.RoleSubscriber); err != nil {
		t.Fatalf("demote subscriber: %v", err)
	}

	return channelKeyTestEnv{
		svc: svc, ctx: ctx, chatID: chat.ID, ownerID: owner.ID,
		adminID: admin.ID, subscriber: subscriber.ID,
	}
}

func TestChannelKeyPublishListAndMonotonicVersion(t *testing.T) {
	env := setupChannelKeyTest(t)
	svc, ctx, chatID, ownerID, adminID, subscriberID := env.svc, env.ctx, env.chatID, env.ownerID, env.adminID, env.subscriber

	if err := putChannelKeyTest(ctx, t, svc, ownerID, chatID, channelTestKeyInput(1, ownerID, adminID)); err != nil {
		t.Fatalf("publish key v1: %v", err)
	}

	adminKeys, err := svc.ChannelKeys(ctx, adminID, chatID)
	if err != nil {
		t.Fatalf("admin ChannelKeys: %v", err)
	}
	if len(adminKeys) != 1 || len(adminKeys[0].Envelopes) != 2 {
		t.Fatalf("admin view = %+v, want one key with two envelopes", adminKeys)
	}
	if adminKeys[0].ChatID != chatID {
		t.Fatalf("chatId = %q, want %q", adminKeys[0].ChatID, chatID)
	}

	subKeys, err := svc.ChannelKeys(ctx, subscriberID, chatID)
	if err != nil {
		t.Fatalf("subscriber ChannelKeys: %v", err)
	}
	if len(subKeys) != 1 || len(subKeys[0].Envelopes) != 0 {
		t.Fatalf("subscriber must not receive envelopes: %+v", subKeys)
	}

	if err := putChannelKeyTest(ctx, t, svc, adminID, chatID, channelTestKeyInput(2, ownerID, adminID)); err != nil {
		t.Fatalf("publish key v2: %v", err)
	}
	if err := putChannelKeyTest(ctx, t, svc, ownerID, chatID, channelTestKeyInput(2, ownerID, adminID)); !errors.Is(err, ErrChannelKeyStale) {
		t.Fatalf("replayed version error = %v, want ErrChannelKeyStale", err)
	}
	if err := putChannelKeyTest(ctx, t, svc, ownerID, chatID, channelTestKeyInput(1, ownerID, adminID)); !errors.Is(err, ErrChannelKeyStale) {
		t.Fatalf("stale version error = %v, want ErrChannelKeyStale", err)
	}

	keys, err := svc.ChannelKeys(ctx, ownerID, chatID)
	if err != nil {
		t.Fatalf("owner ChannelKeys: %v", err)
	}
	if len(keys) != 2 || keys[0].Version != 1 || keys[1].Version != 2 {
		t.Fatalf("key versions = %+v, want [1, 2]", keys)
	}
}

func TestChannelKeyPublishValidation(t *testing.T) {
	env := setupChannelKeyTest(t)
	svc, ctx, chatID, ownerID, subscriberID := env.svc, env.ctx, env.chatID, env.ownerID, env.subscriber

	if err := putChannelKeyTest(ctx, t, svc, subscriberID, chatID, channelTestKeyInput(1, subscriberID)); !errors.Is(err, ErrChannelRoleForbidden) {
		t.Fatalf("subscriber publish error = %v, want ErrChannelRoleForbidden", err)
	}
	if err := putChannelKeyTest(ctx, t, svc, ownerID, chatID, channelTestKeyInput(1, ownerID, subscriberID)); !errors.Is(err, ErrInvalidChannelKey) {
		t.Fatalf("subscriber envelope error = %v, want ErrInvalidChannelKey", err)
	}

	bad := channelTestKeyInput(1, ownerID)
	bad.SignPublicKey = "not-base64"
	if err := putChannelKeyTest(ctx, t, svc, ownerID, chatID, bad); !errors.Is(err, ErrInvalidChannelKey) {
		t.Fatalf("invalid sign key error = %v, want ErrInvalidChannelKey", err)
	}

	serverChat, err := svc.repos.Chats.CreateChannel(ctx, "Public", ownerID, "", ChannelModeServer, "")
	if err != nil {
		t.Fatalf("create server channel: %v", err)
	}
	if err := putChannelKeyTest(ctx, t, svc, ownerID, serverChat.ID, channelTestKeyInput(1, ownerID)); !errors.Is(err, ErrChannelKeyUnsupported) {
		t.Fatalf("server channel key error = %v, want ErrChannelKeyUnsupported", err)
	}
}

func channelTestV3Payload(senderID string) string {
	return `{"v":3,"nonce":"` + channelTestKeyBytes(1, xchachaNonceLen) + `","senderKey":"` + channelTestKeyBytes(3, x25519KeyLen) +
		`","identityKey":"` + channelTestKeyBytes(4, ed25519KeyLen) + `","identitySig":"` + channelTestKeyBytes(5, ed25519SigLen) +
		`","envelopes":[{"keyId":"` + senderID + `","keyVersion":1,"box":"` + channelTestKeyBytes(2, easyBoxLen) + `","nonce":"` + channelTestKeyBytes(1, xchachaNonceLen) + `"}]}`
}

func TestChannelServerModeRequiresPlaintext(t *testing.T) {
	env := setupChannelKeyTest(t)
	svc, ctx, ownerID := env.svc, env.ctx, env.ownerID
	chat, err := svc.repos.Chats.CreateChannel(ctx, "Public", ownerID, "", ChannelModeServer, "public_news")
	if err != nil {
		t.Fatalf("create public channel: %v", err)
	}
	full, ok := svc.repos.Chats.GetChat(ctx, chat.ID)
	if !ok {
		t.Fatal("public channel not found")
	}

	if _, _, err := svc.SendMessageWithResult(ctx, full, "", ownerID, "Owner", &SendMessageInput{
		Text: "plaintext post",
	}); err != nil {
		t.Fatalf("plaintext public channel post rejected: %v", err)
	}

	if _, _, err := svc.SendMessageWithResult(ctx, full, "", ownerID, "Owner", &SendMessageInput{
		Text:             "ciphertext",
		Encrypted:        true,
		EncryptedPayload: channelTestV3Payload(ownerID),
	}); !errors.Is(err, ErrChannelPlaintextRequired) {
		t.Fatalf("encrypted public channel post error = %v, want ErrChannelPlaintextRequired", err)
	}
}

func channelTestV4Payload(t *testing.T, senderID string, version int, contentKey *ChannelKeyInput) string {
	t.Helper()
	nonce := channelTestKeyBytes(0x77, xchachaNonceLen)
	contentEnvelope := ChannelKeyEnvelope{KeyID: senderID, KeyVersion: 1, Box: channelTestKeyBytes(0x88, 80)}
	authorEnvelope := ChannelKeyEnvelope{KeyID: senderID, KeyVersion: 1, Box: channelTestKeyBytes(0x99, 80)}
	body := map[string]any{
		"v":                 4,
		"nonce":             nonce,
		"channelKeyVersion": version,
		"channelSignKey":    contentKey.SignPublicKey,
		"channelBoxKey":     contentKey.BoxPublicKey,
		"signature":         channelTestKeyBytes(0xaa, ed25519SigLen),
		"envelopes":         []ChannelKeyEnvelope{contentEnvelope},
		"authorEnvelopes":   []ChannelKeyEnvelope{authorEnvelope},
	}
	return mustJSON(t, body)
}

func TestChannelV4PayloadGate(t *testing.T) {
	env := setupChannelKeyTest(t)
	svc, ctx, chatID, ownerID, adminID, subscriberID := env.svc, env.ctx, env.chatID, env.ownerID, env.adminID, env.subscriber
	if err := putChannelKeyTest(ctx, t, svc, ownerID, chatID, channelTestKeyInput(1, ownerID, adminID)); err != nil {
		t.Fatalf("publish key: %v", err)
	}
	key := channelTestKeyInput(1, ownerID, adminID)

	chat, ok := svc.repos.Chats.GetChat(ctx, chatID)
	if !ok {
		t.Fatal("channel not found")
	}
	validPayload := channelTestV4Payload(t, ownerID, 1, &key)

	if _, _, err := svc.SendMessageWithResult(ctx, chat, "", ownerID, "Owner", &SendMessageInput{
		Text: "ciphertext", Encrypted: true, EncryptedPayload: validPayload,
	}); err != nil {
		t.Fatalf("valid v4 channel post rejected: %v", err)
	}

	v3Payload := `{"v":3,"nonce":"` + channelTestKeyBytes(1, 24) + `","senderKey":"` + channelTestKeyBytes(3, 32) +
		`","identityKey":"` + channelTestKeyBytes(4, 32) + `","identitySig":"` + channelTestKeyBytes(5, 64) +
		`","envelopes":[{"keyId":"` + ownerID + `","keyVersion":1,"box":"` + channelTestKeyBytes(2, 48) + `","nonce":"` + channelTestKeyBytes(1, 24) + `"}]}`
	if _, _, err := svc.SendMessageWithResult(ctx, chat, "", ownerID, "Owner", &SendMessageInput{
		Text: "ciphertext", Encrypted: true, EncryptedPayload: v3Payload,
	}); !errors.Is(err, ErrChannelPayloadRequired) {
		t.Fatalf("v3 post in encrypted channel error = %v, want ErrChannelPayloadRequired", err)
	}

	if _, _, err := svc.SendMessageWithResult(ctx, chat, "", ownerID, "Owner", &SendMessageInput{
		Text: "plaintext",
	}); !errors.Is(err, ErrMissingEncryptedPayload) {
		t.Fatalf("plaintext post in encrypted channel error = %v, want ErrMissingEncryptedPayload", err)
	}

	var stale map[string]any
	if err := json.Unmarshal([]byte(validPayload), &stale); err != nil {
		t.Fatal(err)
	}
	stale["channelKeyVersion"] = 0
	if _, _, err := svc.SendMessageWithResult(ctx, chat, "", ownerID, "Owner", &SendMessageInput{
		Text: "ciphertext", Encrypted: true, EncryptedPayload: mustJSON(t, stale),
	}); err == nil {
		t.Fatal("stale channel key version was accepted")
	}

	badAuthorPayload := channelTestV4Payload(t, ownerID, 1, &key)
	var badAuthor map[string]any
	if err := json.Unmarshal([]byte(badAuthorPayload), &badAuthor); err != nil {
		t.Fatal(err)
	}
	badAuthor["authorEnvelopes"] = []ChannelKeyEnvelope{{KeyID: subscriberID, KeyVersion: 1, Box: channelTestKeyBytes(0x99, 80)}}
	if _, _, err := svc.SendMessageWithResult(ctx, chat, "", ownerID, "Owner", &SendMessageInput{
		Text: "ciphertext", Encrypted: true, EncryptedPayload: mustJSON(t, badAuthor),
	}); !errors.Is(err, ErrInvalidEncryptedPayload) {
		t.Fatalf("author envelope to subscriber error = %v, want ErrInvalidEncryptedPayload", err)
	}
}

func TestChannelMessageHidesAuthorFromSubscribers(t *testing.T) {
	env := setupChannelKeyTest(t)
	svc, ctx, chatID, ownerID, adminID, subscriberID := env.svc, env.ctx, env.chatID, env.ownerID, env.adminID, env.subscriber
	if err := putChannelKeyTest(ctx, t, svc, ownerID, chatID, channelTestKeyInput(1, ownerID, adminID)); err != nil {
		t.Fatalf("publish key: %v", err)
	}
	key := channelTestKeyInput(1, ownerID, adminID)
	chat, ok := svc.repos.Chats.GetChat(ctx, chatID)
	if !ok {
		t.Fatal("channel not found")
	}
	payload := channelTestV4Payload(t, ownerID, 1, &key)
	if _, _, err := svc.SendMessageWithResult(ctx, chat, "", ownerID, "Owner", &SendMessageInput{
		Text: "ciphertext", Encrypted: true, EncryptedPayload: payload,
	}); err != nil {
		t.Fatalf("send channel post: %v", err)
	}

	for _, viewer := range []struct {
		id         string
		wantFromID string
	}{
		{ownerID, ownerID},
		{adminID, ownerID},
		{subscriberID, ""},
	} {
		messages, _, err := svc.GetMessages(ctx, chat, viewer.id, 10, "", nil)
		if err != nil || len(messages) != 1 {
			t.Fatalf("GetMessages(%s) = %v, err=%v", viewer.id, messages, err)
		}
		if messages[0].FromID != viewer.wantFromID {
			t.Fatalf("GetMessages(%s).fromId = %q, want %q", viewer.id, messages[0].FromID, viewer.wantFromID)
		}
		if viewer.wantFromID == "" && messages[0].FromNick != "" {
			t.Fatalf("subscriber fromNick = %q, want empty", messages[0].FromNick)
		}
	}
}

func TestDeleteChannelRemovesKeys(t *testing.T) {
	env := setupChannelKeyTest(t)
	svc, ctx, chatID, ownerID, adminID := env.svc, env.ctx, env.chatID, env.ownerID, env.adminID
	if err := putChannelKeyTest(ctx, t, svc, ownerID, chatID, channelTestKeyInput(1, ownerID, adminID)); err != nil {
		t.Fatalf("publish key: %v", err)
	}
	chat, ok := svc.repos.Chats.GetChat(ctx, chatID)
	if !ok {
		t.Fatal("channel not found")
	}
	if err := svc.DeleteChat(ctx, chat); err != nil {
		t.Fatalf("DeleteChat: %v", err)
	}
	if keys, err := svc.repos.ChannelKeys.ChannelKeys(ctx, chatID); err != nil || len(keys) != 0 {
		t.Fatalf("keys survived channel delete: keys=%v err=%v", keys, err)
	}
}

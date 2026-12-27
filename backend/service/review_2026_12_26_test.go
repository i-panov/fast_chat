package service

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"testing"
	"time"

	"fast_chat/model"
)

func TestFederatedSubscriberCannotPostAndE2EEValidated(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	chat := &model.Chat{
		ID:           "channel-fed",
		Type:         chatTypeChannel,
		Members:      []string{"owner:rem", "sub:rem", "a:loc"},
		Roles:        map[string]string{"owner:rem": "owner", "sub:rem": "subscriber"},
		RemoteServer: "rem",
		CreatedAt:    time.Now().UTC(),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}

	// A subscriber of a remote channel cannot post.
	if _, err := s.SendFederatedMessage(ctx, chat, &FederatedInboundMessage{
		ID: "m1", FromID: "sub:rem", FromNick: "sub", Text: "hi",
	}, MaxMessageLen); !errors.Is(err, ErrChannelReadOnly) {
		t.Fatalf("subscriber post error = %v, want ErrChannelReadOnly", err)
	}

	// In an E2EE channel the owner must supply a valid encrypted payload.
	chat.EncryptionMode = ChannelModeE2EE
	if _, err := s.SendFederatedMessage(ctx, chat, &FederatedInboundMessage{
		ID: "m2", FromID: "owner:rem", FromNick: "owner", Text: "plain",
	}, MaxMessageLen); !errors.Is(err, ErrMissingEncryptedPayload) {
		t.Fatalf("plaintext in E2EE channel error = %v, want ErrMissingEncryptedPayload", err)
	}
}

func TestFederatedFileConflictRejectsOtherMembersUpload(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	if _, err := s.repos.Users.CreateUser(ctx, "a@loc.local", "a", "loc", time.Hour); err != nil {
		t.Fatal(err)
	}
	if _, err := s.repos.Users.CreateUser(ctx, "owner@rem.local", "owner", "rem", time.Hour); err != nil {
		t.Fatal(err)
	}
	chat := &model.Chat{
		ID: "c-file", Members: []string{"owner:rem", "other:rem", "a:loc"},
		Roles: map[string]string{"owner:rem": "owner", "other:rem": "owner"}, RemoteServer: "rem",
		CreatedAt: time.Now().UTC(),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	// Existing local file uploaded by another member.
	if err := s.repos.Files.CreateRemoteFile(ctx, &model.File{
		ID: "f-shared", Hash: "h", MimeType: "text/plain", Size: 1,
		OriginalName: "a.txt", UploadedBy: "other:rem",
	}); err != nil {
		t.Fatal(err)
	}

	msg, err := s.SendFederatedMessage(ctx, chat, &FederatedInboundMessage{
		ID: "m1", FromID: "owner:rem", FromNick: "owner", Text: "see file",
		Files: []model.FileInfo{{ID: "f-shared", Hash: "h", MimeType: "text/plain", Size: 1, OriginalName: "a.txt"}},
	}, MaxMessageLen)
	if err != nil {
		t.Fatal(err)
	}
	if len(msg.Files) != 0 {
		t.Fatalf("foreign file was revived onto the message: %+v", msg.Files)
	}
}

func TestChannelAnonymityLastMessageAndThreadMasked(t *testing.T) {
	env := setupChannelKeyTest(t)
	svc, ctx, chatID, ownerID, subscriberID := env.svc, env.ctx, env.chatID, env.ownerID, env.subscriber

	parent := &model.Message{
		ID: "anon-parent", ChatID: chatID, FromID: ownerID, FromNick: "owner",
		Text: "secret post", CreatedAt: time.Now().UTC(),
	}
	if err := svc.repos.Messages.AddRawMessage(ctx, parent); err != nil {
		t.Fatal(err)
	}

	views, err := svc.GetChatsE(ctx, subscriberID)
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range views {
		if v.ID == chatID {
			if v.LastMessage == nil || v.LastMessage.FromID != "" {
				t.Fatalf("subscriber lastMessage leaked author: %+v", v.LastMessage)
			}
		}
	}

	chat, ok := svc.repos.Chats.GetChat(ctx, chatID)
	if !ok {
		t.Fatal("chat not found")
	}
	thread, err := svc.CreateThread(ctx, chat, chatID, parent.ID, subscriberID)
	if err != nil {
		t.Fatal(err)
	}
	if thread.ParentMessageFrom != "" {
		t.Fatalf("CreateThread leaked parent author %q to subscriber", thread.ParentMessageFrom)
	}
}

func TestTypingSuppressedInE2EEChannelAndStopThrottled(t *testing.T) {
	env := setupChannelKeyTest(t)
	svc, ctx, chatID, adminID := env.svc, env.ctx, env.chatID, env.adminID
	recorder := &eventRecorder{}
	svc.events = recorder

	chat, ok := svc.repos.Chats.GetChat(ctx, chatID)
	if !ok {
		t.Fatal("chat not found")
	}
	if !svc.HandleTyping(ctx, chat, chatID, adminID, "admin", true) {
		t.Fatal("typing in E2EE channel must be accepted-and-suppressed")
	}
	if len(recorder.all()) != 0 {
		t.Fatalf("typing leaked %d events in E2EE channel", len(recorder.all()))
	}

	// Stop events are throttled too, so a subscriber cannot amplify fan-out.
	throttled := newFedTestService(t)
	plain := &model.Chat{ID: "group-1", Type: chatTypeGroup, Members: []string{"a", "b"}}
	old := nowFunc
	defer func() { nowFunc = old }()
	base := time.Now()
	nowFunc = func() time.Time { return base }
	if throttled.HandleTyping(ctx, plain, plain.ID, "a", "a", true) {
		t.Fatal("first active event throttled")
	}
	// A different event type is throttled within the window.
	if !throttled.HandleTyping(ctx, plain, plain.ID, "a", "a", false) {
		t.Fatal("stop event within throttle window must be throttled")
	}
}

func TestSyncCursorSafetyLagAndPeerCursorClamp(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	user, err := s.repos.Users.CreateUser(ctx, "sync@test.local", "syncuser", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := s.Sync(ctx, user.ID, time.Unix(0, 0).UTC(), "", 100)
	if err != nil {
		t.Fatal(err)
	}
	if time.Since(resp.ServerNow) < 4*time.Second {
		t.Fatalf("ServerNow %v is not behind wall clock by the safety lag", resp.ServerNow)
	}

	now := time.Now().UTC()
	if got := clampPeerCursor(now.Add(time.Hour), now); !got.Equal(now.Add(peerClockSkewTolerance)) {
		t.Fatalf("future cursor = %v, want clamped to %v", got, now.Add(peerClockSkewTolerance))
	}
	past := now.Add(-time.Hour)
	if got := clampPeerCursor(past, now); !got.Equal(past) {
		t.Fatalf("past cursor changed to %v", got)
	}
}

func TestChannelKeyViewHidesRotationMetadataFromSubscriber(t *testing.T) {
	env := setupChannelKeyTest(t)
	svc, ctx, chatID, ownerID, adminID, subscriberID := env.svc, env.ctx, env.chatID, env.ownerID, env.adminID, env.subscriber
	if err := putChannelKeyTest(ctx, t, svc, ownerID, chatID, channelTestKeyInput(1, ownerID, adminID)); err != nil {
		t.Fatal(err)
	}
	keys, err := svc.ChannelKeys(ctx, subscriberID, chatID)
	if err != nil {
		t.Fatal(err)
	}
	if len(keys) != 1 {
		t.Fatalf("keys = %+v", keys)
	}
	if keys[0].CreatedBy != "" || keys[0].PublisherKey != "" || keys[0].PublisherIdentityKey != "" || keys[0].PublisherIdentitySig != "" {
		t.Fatalf("subscriber key view leaked admin metadata: %+v", keys[0])
	}
	adminKeys, err := svc.ChannelKeys(ctx, adminID, chatID)
	if err != nil {
		t.Fatal(err)
	}
	if adminKeys[0].CreatedBy == "" || len(adminKeys[0].Envelopes) != 2 {
		t.Fatalf("admin key view missing metadata: %+v", adminKeys[0])
	}

	// Demoting an admin requires a fresh key version before new posts.
	if _, err := svc.SetMemberRole(ctx, chatID, ownerID, adminID, "subscriber"); err != nil {
		t.Fatal(err)
	}
	chat, _ := svc.repos.Chats.GetChat(ctx, chatID)
	if !chat.KeyRotationRequired {
		t.Fatal("demoting an E2EE channel admin must mark key rotation required")
	}
	if err := putChannelKeyTest(ctx, t, svc, ownerID, chatID, channelTestKeyInput(2, ownerID)); err != nil {
		t.Fatal(err)
	}
	chat, _ = svc.repos.Chats.GetChat(ctx, chatID)
	if chat.KeyRotationRequired {
		t.Fatal("publishing a new key version must clear the rotation flag")
	}
}

func TestSanitizeFederatedICE(t *testing.T) {
	valid := map[string]any{
		"stun": []string{"stun:stun.example.com:3478"},
		"turn": []map[string]any{{
			"urls": []string{"turns:turn.example.com:5349"}, "username": "u", "credential": "c",
		}},
	}
	if _, err := sanitizeFederatedICE(valid); err != nil {
		t.Fatalf("valid ICE rejected: %v", err)
	}
	bad := []any{
		map[string]any{"turn": []map[string]any{{"urls": []string{"http://evil.example"}, "username": "u", "credential": "c"}}},
		map[string]any{"stun": []string{"turn:stun.example.com"}},
		map[string]any{"turn": []map[string]any{{"urls": []string{"turn:t.example.com"}, "username": "u\n", "credential": "c"}}},
		"not-an-object",
	}
	for i, raw := range bad {
		if _, err := sanitizeFederatedICE(raw); !errors.Is(err, ErrInvalidIceServers) {
			t.Fatalf("case %d: error = %v, want ErrInvalidIceServers", i, err)
		}
	}
}

func TestPutGroupCallKeyOnlyRekeyOwner(t *testing.T) {
	s, _, alice, bob, chatID := newGroupCallService(t)
	ctx := context.Background()
	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	call, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID)
	if !ok {
		t.Fatal("call not active")
	}
	if err := s.PutGroupCallKey(ctx, bob.ID, call.ID, 1, `[{"to":"x"}]`); !errors.Is(err, ErrGroupCallKeyForbidden) {
		t.Fatalf("non-owner publish error = %v, want ErrGroupCallKeyForbidden", err)
	}
	if err := s.PutGroupCallKey(ctx, alice.ID, call.ID, 1, `[{"to":"x"}]`); err != nil {
		t.Fatalf("owner publish failed: %v", err)
	}
}

func TestAdminResetUserKeyVersion(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	admin, err := s.repos.Users.CreateUser(ctx, "admin@test.local", "admin", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Admin.AdminSetUserAdmin(ctx, admin.ID, true, nil); err != nil {
		t.Fatal(err)
	}
	target, err := s.repos.Users.CreateUser(ctx, "target@test.local", "target", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.testDB().Model(&model.User{}).Where("id = ?", target.ID).
		Updates(map[string]any{"key_version": 1 << 20, "public_key": channelTestKeyBytes(1, 32)}).Error; err != nil {
		t.Fatal(err)
	}
	if err := s.AdminResetUserKeyVersion(ctx, admin.ID, target.ID, 2); err != nil {
		t.Fatal(err)
	}
	_, _, version, ok := s.repos.Users.GetUserMasterKey(ctx, target.ID)
	if !ok || version != 2 {
		t.Fatalf("key version = %d ok=%v, want 2", version, ok)
	}
	if err := s.AdminResetUserKeyVersion(ctx, admin.ID, target.ID, 0); !errors.Is(err, ErrMasterKeyVersionInvalid) {
		t.Fatalf("zero version error = %v", err)
	}
}

func TestValidateAccountKeySignature(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	accountPub := base64.StdEncoding.EncodeToString(make([]byte, 32))
	identityPub := base64.StdEncoding.EncodeToString(pub)
	msg := fmt.Sprintf("account-key:%d|%s", 3, accountPub)
	sig := base64.RawURLEncoding.EncodeToString(ed25519.Sign(priv, []byte(msg)))
	if err := ValidateAccountKeySignature(accountPub, identityPub, sig, 3); err != nil {
		t.Fatalf("valid signature rejected: %v", err)
	}
	if err := ValidateAccountKeySignature(accountPub, identityPub, sig, 4); err == nil {
		t.Fatal("signature for another version accepted")
	}
	if err := ValidateAccountKeySignature(accountPub, identityPub, "", 3); err != nil {
		t.Fatalf("legacy empty signature must stay accepted: %v", err)
	}
}

func TestCreateGroupChatIntentIdempotent(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "owner@test.local", "owner", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	first, err := s.CreateGroupChatWithIntent(ctx, owner.ID, "Team", nil, "intent-123")
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.CreateGroupChatWithIntent(ctx, owner.ID, "Team", nil, "intent-123")
	if err != nil {
		t.Fatal(err)
	}
	if second.ID != first.ID {
		t.Fatalf("retry created a second chat: %s vs %s", second.ID, first.ID)
	}
	if _, err := s.CreateGroupChatWithIntent(ctx, owner.ID, "Team", nil, "bad intent!"); !errors.Is(err, ErrIntentIDInvalid) {
		t.Fatalf("invalid intent error = %v", err)
	}
}

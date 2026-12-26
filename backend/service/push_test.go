package service

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"fast_chat/calls"
	"fast_chat/config"
	"fast_chat/model"
	"fast_chat/push"
	"fast_chat/sse"
	"fast_chat/store"
)

func newPushTestService(t *testing.T) *Service {
	t.Helper()

	db, err := store.InitDB(t.Context(), filepath.Join(t.TempDir(), "db.sqlite"))
	if err != nil {
		t.Fatal(err)
	}

	cfg := &config.Config{
		Server:   config.ServerConfig{Domain: "localhost:8080", Port: 8080},
		CORS:     config.CORSConfig{Origin: "*"},
		Database: config.DatabaseConfig{Path: ":memory:"},
		Auth: config.AuthConfig{
			TokenExpiry:        24 * time.Hour,
			TokenExpiryWarning: 5 * time.Minute,
		},
	}

	st := store.New(db)
	return registerTestStore(t, New(st, cfg, sse.NewHub(time.Minute), nil), st)
}

type mockPushService struct {
	sent chan []byte
	// subs, when set, receives the subscriptions passed to SendToUser so a
	// test can assert which sessions were selected.
	subs chan []model.PushSubscription
}

func (m *mockPushService) SendToUser(_ context.Context, payload []byte, subs []model.PushSubscription) {
	if m.subs != nil {
		select {
		case m.subs <- subs:
		default:
		}
	}

	select {
	case m.sent <- payload:
	default:
	}
}

func (m *mockPushService) PublicKey() string { return "pk" }

// Test-send state: the pushed payloads and the per-subscription errors the
// test wants SendTestPush to surface.
type mockSyncPush struct {
	mockPushService
	syncPayload []byte
	syncSubs    []model.PushSubscription
	syncErrors  []error
}

func (m *mockSyncPush) SendToUserSync(_ context.Context, payload []byte, subs []model.PushSubscription) []push.DeliveryError {
	m.syncPayload = payload
	m.syncSubs = subs

	out := make([]push.DeliveryError, 0, len(m.syncErrors))
	for _, err := range m.syncErrors {
		out = append(out, push.DeliveryError{Ntfy: true, Err: err})
	}

	return out
}

func TestSendPushForMessageNilServiceIsNoop(t *testing.T) {
	s := newPushTestService(t)
	// push is nil by default: must not panic.
	s.SendPushForMessage(context.Background(), &model.Chat{ID: "c1"}, nil, "", "alice:localhost:8080")
}

// A caller that passes no message (or no chat) must not panic the request: the
// payload builder dereferences both.
func TestSendPushForMessageNilMessageIsNoop(t *testing.T) {
	s := newPushTestService(t)

	recorder := &mockPushService{sent: make(chan []byte, 1)}
	s.push = recorder

	// The recipient has an offline subscription, so the payload would be
	// built if the guard were missing.
	chat, err := s.repos.Chats.CreateChat(context.Background(), "alice:test", "bob:test", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.repos.Push.AddPushSubscriptionForSession(
		context.Background(), "bob:test", "s-1", "https://fcm.googleapis.com/fcm/send/abc", "p", "a",
	); err != nil {
		t.Fatal(err)
	}

	s.SendPushForMessage(context.Background(), chat, nil, "", "bob:test")
	s.SendPushForMessage(context.Background(), nil, &model.Message{ID: "m"}, "", "bob:test")

	select {
	case payload := <-recorder.sent:
		t.Fatalf("a nil message/chat must not produce a push, got %s", payload)
	default:
	}
}

func TestSendPushForMessageOnlineRecipientSkipped(t *testing.T) {
	s := newPushTestService(t)

	svc := &mockPushService{sent: make(chan []byte, 1)}
	s.push = svc

	alice := registerPushTestUser(t, s, "alice")

	// Mark alice as online so SendToUser is never invoked.
	s.repos.Presence.AddConnectionForSession(alice.ID, "")

	msg := &model.Message{ID: "m1", ChatID: "c1", FromID: alice.ID, FromNick: "alice"}
	s.SendPushForMessage(context.Background(), &model.Chat{ID: "c1"}, msg, "", alice.ID)

	select {
	case <-svc.sent:
		t.Fatal("online recipient must not trigger push")
	case <-time.After(100 * time.Millisecond):
	}
}

func TestSendPushForMessageOfflineWithSubscriptions(t *testing.T) {
	s := newPushTestService(t)

	mock := &mockPushService{sent: make(chan []byte, 1)}
	s.push = mock

	alice := registerPushTestUser(t, s, "alice")

	// Seed a subscription for alice (who is offline by default).
	if _, err := s.repos.Push.AddPushSubscriptionForSession(context.Background(), alice.ID, "", "https://fcm.googleapis.com/fcm/send/xyz", "dGVzdA==", "aHVl"); err != nil {
		t.Fatal(err)
	}

	msg := &model.Message{ID: "m1", ChatID: "c1", FromID: alice.ID, FromNick: "alice"}
	s.SendPushForMessage(context.Background(), &model.Chat{ID: "c1"}, msg, "", alice.ID)

	select {
	case payload := <-mock.sent:
		if !strings.Contains(string(payload), `"messageId":"m1"`) {
			t.Errorf("unexpected push payload: %s", payload)
		}

		if !strings.Contains(string(payload), `"chatId":"c1"`) {
			t.Errorf("push payload missing chatId: %s", payload)
		}
	case <-time.After(time.Second):
		t.Fatal("expected SendToUser to be called for offline recipient with subscriptions")
	}
}

func TestSendPushForMessageCarriesSenderAndChatName(t *testing.T) {
	s := newPushTestService(t)

	mock := &mockPushService{sent: make(chan []byte, 1)}
	s.push = mock

	alice := registerPushTestUser(t, s, "alice")
	if _, err := s.repos.Push.AddPushSubscriptionForSession(context.Background(), alice.ID, "", "https://fcm.googleapis.com/fcm/send/sender", "dGVzdA==", "aHVl"); err != nil {
		t.Fatal(err)
	}

	msg := &model.Message{
		ID: "m1", ChatID: "c1", FromID: alice.ID, FromNick: "alice",
		Encrypted: true, Text: "",
	}
	s.SendPushForMessage(context.Background(), &model.Chat{ID: "c1", Type: "group", Name: "Team"}, msg, "", alice.ID)

	select {
	case payload := <-mock.sent:
		raw := string(payload)
		if !strings.Contains(raw, `"title":"alice"`) {
			t.Errorf("push payload lost sender title: %s", raw)
		}
		if !strings.Contains(raw, `"fromNick":"alice"`) {
			t.Errorf("push payload missing fromNick data: %s", raw)
		}
		if !strings.Contains(raw, `"fromId":"`+alice.ID+`"`) {
			t.Errorf("push payload missing fromId for alias lookup: %s", raw)
		}
		if !strings.Contains(raw, `"chatName":"Team"`) {
			t.Errorf("push payload missing chatName data: %s", raw)
		}
		if strings.Contains(raw, "encrypted") || strings.Contains(raw, "text") {
			t.Errorf("push payload must not carry ciphertext: %s", raw)
		}
	case <-time.After(time.Second):
		t.Fatal("expected SendToUser to be called for offline recipient with subscriptions")
	}
}

func TestSendPushForMessageChannelHidesAuthor(t *testing.T) {
	s := newPushTestService(t)

	mock := &mockPushService{sent: make(chan []byte, 1)}
	s.push = mock

	alice := registerPushTestUser(t, s, "alice")
	if _, err := s.repos.Push.AddPushSubscriptionForSession(context.Background(), alice.ID, "", "https://fcm.googleapis.com/fcm/send/channel", "dGVzdA==", "aHVl"); err != nil {
		t.Fatal(err)
	}

	msg := &model.Message{ID: "m1", ChatID: "c1", FromID: alice.ID, FromNick: "alice", Text: "secret"}
	s.SendPushForMessage(context.Background(), &model.Chat{ID: "c1", Type: chatTypeChannel, Name: "News"}, msg, "", alice.ID)

	select {
	case payload := <-mock.sent:
		raw := string(payload)
		if !strings.Contains(raw, `"title":"News"`) {
			t.Errorf("channel push title = %s, want channel name", raw)
		}
		if strings.Contains(raw, "alice") || strings.Contains(raw, "secret") {
			t.Errorf("channel push leaks author or text: %s", raw)
		}
		if strings.Contains(raw, `"fromId"`) {
			t.Errorf("channel push must not expose a sender id for alias lookup: %s", raw)
		}
	case <-time.After(time.Second):
		t.Fatal("expected SendToUser to be called for offline recipient with subscriptions")
	}
}

func TestOfflinePushSubscriptionsSkipsOnlineSession(t *testing.T) {
	s := newPushTestService(t)
	ctx := context.Background()
	alice := registerPushTestUser(t, s, "alice")

	online, _, err := s.repos.Auth.CreateSession(ctx, alice.ID, "dev-online", "Chrome", "ua", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	offline, _, err := s.repos.Auth.CreateSession(ctx, alice.ID, "dev-offline", "Phone", "ua", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	for _, session := range []*model.Session{online, offline} {
		if _, err := s.repos.Push.AddPushSubscriptionForSession(
			ctx, alice.ID, session.ID,
			"https://fcm.googleapis.com/fcm/send/"+session.DeviceID, "dGVzdA==", "aHVl",
		); err != nil {
			t.Fatal(err)
		}
	}

	s.repos.Presence.AddConnectionForSession(alice.ID, online.ID)

	subs := s.offlinePushSubscriptions(ctx, alice.ID)
	if len(subs) != 1 {
		t.Fatalf("subscriptions = %+v, want only the offline device", subs)
	}
	if subs[0].SessionID != offline.ID {
		t.Fatalf("session = %q, want %q", subs[0].SessionID, offline.ID)
	}
}

// An expired session is no longer usable for auth, but the device must still
// be notified: the user may simply have closed the app for longer than the
// token TTL, and the token is refreshed when the app opens again.
func TestOfflinePushSubscriptionsIncludesExpiredSession(t *testing.T) {
	s := newPushTestService(t)
	ctx := context.Background()
	alice := registerPushTestUser(t, s, "alice")

	session, _, err := s.repos.Auth.CreateSession(ctx, alice.ID, "dev-1", "Chrome", "ua", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.repos.Push.AddPushSubscriptionForSession(
		ctx, alice.ID, session.ID, "https://fcm.googleapis.com/fcm/send/expired", "dGVzdA==", "aHVl",
	); err != nil {
		t.Fatal(err)
	}

	if err := s.testDB().Model(&model.Session{}).Where("id = ?", session.ID).
		Update("expires_at", time.Now().UTC().Add(-time.Hour)).Error; err != nil {
		t.Fatal(err)
	}

	subs := s.offlinePushSubscriptions(ctx, alice.ID)
	if len(subs) != 1 || subs[0].SessionID != session.ID {
		t.Fatalf("subscriptions = %+v, want the expired session to receive push", subs)
	}
}

// A subscription whose session was revoked (or never existed) must never
// receive a push, even when its row survived the cleanup.
func TestOfflinePushSubscriptionsSkipsDeadSession(t *testing.T) {
	s := newPushTestService(t)
	ctx := context.Background()
	alice := registerPushTestUser(t, s, "alice")

	session, _, err := s.repos.Auth.CreateSession(ctx, alice.ID, "dev-1", "Chrome", "ua", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Auth.RevokeSession(ctx, alice.ID, session.ID); err != nil {
		t.Fatal(err)
	}

	for sessionID, endpoint := range map[string]string{
		session.ID:        "https://fcm.googleapis.com/fcm/send/dead",
		"missing-session": "https://fcm.googleapis.com/fcm/send/ghost",
	} {
		if _, err := s.repos.Push.AddPushSubscriptionForSession(
			ctx, alice.ID, sessionID, endpoint, "dGVzdA==", "aHVl",
		); err != nil {
			t.Fatal(err)
		}
	}

	if subs := s.offlinePushSubscriptions(ctx, alice.ID); len(subs) != 0 {
		t.Fatalf("subscriptions = %+v, want none for dead sessions", subs)
	}
}

func registerPushTestUser(t *testing.T, s *Service, nick string) *model.User {
	t.Helper()

	user, err := s.repos.Users.CreateUser(context.Background(), nick+"@test.local", nick, "localhost:8080", time.Hour)
	if err != nil {
		t.Fatalf("create user %s: %v", nick, err)
	}

	return user
}

// newCallPushTest prepares a service whose push sender records the selected
// subscriptions, and a call from alice to bob.
func newCallPushTest(t *testing.T) (*Service, *mockPushService, *calls.Call) {
	t.Helper()

	s := newPushTestService(t)
	mock := &mockPushService{
		sent: make(chan []byte, 1),
		subs: make(chan []model.PushSubscription, 1),
	}
	s.push = mock

	alice := registerPushTestUser(t, s, "alice")
	bob := registerPushTestUser(t, s, "bob")

	return s, mock, &calls.Call{
		ID:       "call-1",
		CallerID: alice.ID,
		CalleeID: bob.ID,
		ChatID:   "chat-1",
	}
}

func TestCallPushNotifiesOnlyOfflineSessions(t *testing.T) {
	s, mock, call := newCallPushTest(t)
	ctx := context.Background()

	online, _, err := s.repos.Auth.CreateSession(ctx, call.CalleeID, "dev-online", "Chrome", "ua", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	offline, _, err := s.repos.Auth.CreateSession(ctx, call.CalleeID, "dev-offline", "Phone", "ua", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	for _, session := range []*model.Session{online, offline} {
		if _, err := s.repos.Push.AddPushSubscriptionForSession(
			ctx, call.CalleeID, session.ID,
			"https://fcm.googleapis.com/fcm/send/"+session.DeviceID, "dGVzdA==", "aHVl",
		); err != nil {
			t.Fatal(err)
		}
	}

	s.repos.Presence.AddConnectionForSession(call.CalleeID, online.ID)

	s.sendCallPush(ctx, call)

	select {
	case subs := <-mock.subs:
		if len(subs) != 1 || subs[0].SessionID != offline.ID {
			t.Fatalf("pushed subscriptions = %+v, want only the offline session", subs)
		}
	case <-time.After(time.Second):
		t.Fatal("expected a call push for the offline session")
	}
}

func TestCallPushSkipsOnlineCallee(t *testing.T) {
	s, mock, call := newCallPushTest(t)
	ctx := context.Background()

	online, _, err := s.repos.Auth.CreateSession(ctx, call.CalleeID, "dev-online", "Chrome", "ua", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	if _, err := s.repos.Push.AddPushSubscriptionForSession(
		ctx, call.CalleeID, online.ID,
		"https://fcm.googleapis.com/fcm/send/online", "dGVzdA==", "aHVl",
	); err != nil {
		t.Fatal(err)
	}

	s.repos.Presence.AddConnectionForSession(call.CalleeID, online.ID)

	s.sendCallPush(ctx, call)

	select {
	case subs := <-mock.subs:
		t.Fatalf("online callee must not get a call push: %+v", subs)
	case <-time.After(100 * time.Millisecond):
	}
}

func TestIsValidPushEndpointWithNtfy(t *testing.T) {
	if !IsValidPushEndpointWithNtfy("https://fcm.googleapis.com/wp/x", "https://ntfy.example.com") {
		t.Fatal("web push endpoint must stay valid")
	}
	if !IsValidPushEndpointWithNtfy("https://ntfy.example.com/topic1", "https://ntfy.example.com") {
		t.Fatal("ntfy endpoint under configured base must be valid")
	}
	if IsValidPushEndpointWithNtfy("https://evil.example.com/topic1", "https://ntfy.example.com") {
		t.Fatal("ntfy endpoint outside configured base must be rejected")
	}
}

func TestIsValidPushEndpoint(t *testing.T) {
	cases := []struct {
		endpoint string
		want     bool
	}{
		{"https://fcm.googleapis.com/wp/Sb2/token", true},
		{"https://updates.push.services.mozilla.com/wpush/v2/abc", true},
		{"https://web.push.apple.com/QxY", true},
		{"https://wns2-pn1p.notify.windows.com/w/?token=abc", true},
		// A lookalike host must not pass: the endpoint is a request the
		// server makes on its own.
		{"https://fcm.googleapis.com.attacker.test/wp/token", false},
		{"https://web.push.apple.com.attacker.test/QxY", false},
		// The scheme has to be https, and the address has to be a push
		// service.
		{"http://fcm.googleapis.com/wp/token", false},
		{"https://127.0.0.1:8080/", false},
		{"https://localhost/", false},
		{"not a url", false},
		{"", false},
	}

	for _, c := range cases {
		if got := IsValidPushEndpoint(c.endpoint); got != c.want {
			t.Errorf("IsValidPushEndpoint(%q) = %v, want %v", c.endpoint, got, c.want)
		}
	}
}

// A plaintext bot attachment caption lives in the message text, so it reaches
// the push preview like any other bot text.
func TestSendPushForMessageCaptionReachesPreview(t *testing.T) {
	s := newPushTestService(t)

	mock := &mockPushService{sent: make(chan []byte, 1)}
	s.push = mock

	alice := registerPushTestUser(t, s, "alice")
	if _, err := s.repos.Push.AddPushSubscriptionForSession(context.Background(), alice.ID, "", "https://fcm.googleapis.com/fcm/send/caption", "dGVzdA==", "aHVl"); err != nil {
		t.Fatal(err)
	}

	chat := &model.Chat{ID: "c1", BotID: "bot:test"}
	msg := &model.Message{ID: "m1", ChatID: "c1", FromID: "bot:test", FromNick: "bot", Text: "sunset over the bay"}
	s.SendPushForMessage(context.Background(), chat, msg, "", alice.ID)

	select {
	case payload := <-mock.sent:
		if !strings.Contains(string(payload), `"body":"sunset over the bay"`) {
			t.Errorf("caption missing from push preview: %s", payload)
		}
	case <-time.After(time.Second):
		t.Fatal("expected SendToUser to be called for offline recipient with subscriptions")
	}
}

// A location message without text carries no caption, and the payload must
// not leak coordinates: PushPayloadData has no coordinate fields by design,
// only the chat/message/thread deep-link target.
func TestSendPushForMessageLocationLeaksNoCoords(t *testing.T) {
	s := newPushTestService(t)

	mock := &mockPushService{sent: make(chan []byte, 1)}
	s.push = mock

	alice := registerPushTestUser(t, s, "alice")
	if _, err := s.repos.Push.AddPushSubscriptionForSession(context.Background(), alice.ID, "", "https://fcm.googleapis.com/fcm/send/location", "dGVzdA==", "aHVl"); err != nil {
		t.Fatal(err)
	}

	msg := &model.Message{
		ID: "m2", ChatID: "c1", FromID: alice.ID, FromNick: "alice",
		Location: &model.Location{Lat: 55.7558, Lng: 37.6173},
	}
	s.SendPushForMessage(context.Background(), &model.Chat{ID: "c1"}, msg, "", alice.ID)

	select {
	case payload := <-mock.sent:
		raw := string(payload)
		for _, leaked := range []string{"lat", "lng", "55.7558", "37.6173", "Location"} {
			if strings.Contains(raw, leaked) {
				t.Errorf("push payload leaks coordinates via %q: %s", leaked, raw)
			}
		}
		if !strings.Contains(raw, `"messageId":"m2"`) || !strings.Contains(raw, `"chatId":"c1"`) {
			t.Errorf("push payload lost its deep-link target: %s", raw)
		}
	case <-time.After(time.Second):
		t.Fatal("expected SendToUser to be called for offline recipient with subscriptions")
	}
}

var errTestPushDelivery = errors.New("push service returned an error: 404")

// The test button is pressed while the app is in the foreground, so the
// online session must still receive the test push (unlike message pushes).
func TestSendTestPushTargetsSubscriptionsEvenWhenOnline(t *testing.T) {
	s := newPushTestService(t)
	mock := &mockSyncPush{mockPushService: mockPushService{}}
	s.push = mock

	alice := registerPushTestUser(t, s, "alice")
	s.repos.Presence.AddConnectionForSession(alice.ID, "")
	if _, err := s.repos.Push.AddPushSubscriptionForSession(context.Background(), alice.ID, "", "https://fcm.googleapis.com/fcm/send/xyz", "dGVzdA==", "aHVl"); err != nil {
		t.Fatal(err)
	}

	targeted, errs := s.SendTestPush(context.Background(), alice.ID)
	if targeted != 1 || len(errs) != 0 {
		t.Fatalf("targeted = %d, errs = %v, want 1 and none", targeted, errs)
	}
	if len(mock.syncSubs) != 1 {
		t.Fatalf("subs = %+v, want the online subscription", mock.syncSubs)
	}
	if !strings.Contains(string(mock.syncPayload), "Test notification") {
		t.Fatalf("payload = %s, want the test body", mock.syncPayload)
	}
}

func TestSendTestPushWithoutSubscriptionsReportsZero(t *testing.T) {
	s := newPushTestService(t)
	mock := &mockSyncPush{mockPushService: mockPushService{}}
	s.push = mock

	alice := registerPushTestUser(t, s, "alice")

	targeted, errs := s.SendTestPush(context.Background(), alice.ID)
	if targeted != 0 || len(errs) != 0 {
		t.Fatalf("targeted = %d, errs = %v, want 0 and none", targeted, errs)
	}
	if mock.syncPayload != nil {
		t.Fatal("no subscription exists, SendToUserSync must not run")
	}
}

func TestSendTestPushSurfacesDeliveryErrors(t *testing.T) {
	s := newPushTestService(t)
	mock := &mockSyncPush{
		mockPushService: mockPushService{},
		syncErrors:      []error{errTestPushDelivery},
	}
	s.push = mock

	alice := registerPushTestUser(t, s, "alice")
	if _, err := s.repos.Push.AddPushSubscriptionForSession(context.Background(), alice.ID, "", "https://fcm.googleapis.com/fcm/send/xyz", "dGVzdA==", "aHVl"); err != nil {
		t.Fatal(err)
	}

	targeted, errs := s.SendTestPush(context.Background(), alice.ID)
	if targeted != 1 {
		t.Fatalf("targeted = %d, want 1", targeted)
	}
	if len(errs) != 1 || !strings.Contains(errs[0].Error(), "404") {
		t.Fatalf("errs = %v, want one 404 delivery error", errs)
	}
}

func TestSendTestPushNilPushServiceIsNoop(t *testing.T) {
	s := newPushTestService(t)
	targeted, errs := s.SendTestPush(context.Background(), "alice:localhost:8080")
	if targeted != 0 || len(errs) != 0 {
		t.Fatalf("targeted = %d, errs = %v, want 0 and none", targeted, errs)
	}
}

package service

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/livekit/protocol/auth"

	"fast_chat/calls"
	"fast_chat/config"
	"fast_chat/model"
)

func groupCallFixture() model.GroupCall {
	started := time.Now().UTC().Add(-time.Hour)
	ended := started.Add(30 * time.Minute)

	return model.GroupCall{
		ID:               "call-1",
		ChatID:           "chat-1",
		Room:             "chat:chat-1",
		StartedBy:        "alice:test",
		StartedAt:        started,
		EndedAt:          &ended,
		Status:           model.GroupCallStatusEnded,
		PeakParticipants: 4,
		EndReason:        "empty",
	}
}

func TestNewGroupCallTokenGrantsJoin(t *testing.T) {
	cfg := config.LiveKitConfig{
		URL:       "wss://livekit.example.com",
		APIKey:    "test-key",
		APISecret: "0123456789abcdef0123456789abcdef",
	}

	token, err := newGroupCallToken(cfg, "alice:test", "chat:c1", "Alice", "/api/files/avatar-1")
	if err != nil {
		t.Fatal(err)
	}

	verifier, err := auth.ParseAPIToken(token)
	if err != nil {
		t.Fatal(err)
	}
	if verifier.APIKey() != "test-key" {
		t.Fatalf("api key = %q", verifier.APIKey())
	}

	claims, grants, err := verifier.Verify(cfg.APISecret)
	if err != nil {
		t.Fatal(err)
	}
	if claims.Subject != "alice:test" {
		t.Fatalf("identity = %q, want alice:test", claims.Subject)
	}
	if grants.Video == nil || !grants.Video.RoomJoin || grants.Video.Room != "chat:c1" {
		t.Fatalf("video grant = %+v", grants.Video)
	}
	if grants.Video.CanPublish == nil || !*grants.Video.CanPublish {
		t.Fatal("canPublish is not granted")
	}
	if grants.Video.CanSubscribe == nil || !*grants.Video.CanSubscribe {
		t.Fatal("canSubscribe is not granted")
	}
	if grants.Name != "Alice" {
		t.Fatalf("name = %q", grants.Name)
	}

	var metadata groupCallTokenMetadata
	if err := json.Unmarshal([]byte(grants.Metadata), &metadata); err != nil {
		t.Fatal(err)
	}
	if metadata.DisplayName != "Alice" || metadata.AvatarURL != "/api/files/avatar-1" {
		t.Fatalf("metadata = %+v", metadata)
	}
}

func TestGroupCallViewCarriesStoredState(t *testing.T) {
	call := groupCallFixture()

	view := groupCallView(&call)
	if view.ID != call.ID || view.ChatID != call.ChatID || view.Room != call.Room {
		t.Fatalf("view = %+v", view)
	}
	if view.Status != call.Status || view.PeakParticipants != call.PeakParticipants {
		t.Fatalf("view = %+v", view)
	}
	if view.EndedAt == nil || !view.EndedAt.Equal(*call.EndedAt) || view.EndReason != call.EndReason {
		t.Fatalf("view end state = %+v", view)
	}
}

var errLiveKitDown = errors.New("sfu down")

type fakeLiveKitAdmin struct {
	rooms            map[string][]calls.LiveKitParticipant
	err              error
	removed          []string
	closed           []string
	participantReads int
	roomExistsChecks int
}

func (f *fakeLiveKitAdmin) Participants(_ context.Context, room string) ([]calls.LiveKitParticipant, error) {
	f.participantReads++
	if f.err != nil {
		return nil, f.err
	}

	return f.rooms[room], nil
}

func (f *fakeLiveKitAdmin) RemoveParticipant(_ context.Context, room, identity string) error {
	f.removed = append(f.removed, room+"/"+identity)

	return nil
}

func (f *fakeLiveKitAdmin) RoomExists(_ context.Context, room string) (bool, error) {
	f.roomExistsChecks++
	if f.err != nil {
		return false, f.err
	}

	_, ok := f.rooms[room]

	return ok, nil
}

func (f *fakeLiveKitAdmin) CloseRoom(_ context.Context, room string) error {
	f.closed = append(f.closed, room)

	return nil
}

func newGroupCallService(t *testing.T) (*Service, *fakeLiveKitAdmin, *model.User, *model.User, string) {
	t.Helper()

	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled:         true,
		URL:             "wss://livekit.example.com",
		APIKey:          "test-key",
		APISecret:       "0123456789abcdef0123456789abcdef",
		MaxParticipants: 16,
	}

	ctx := context.Background()

	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	bob, err := s.store.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{bob.ID}, "")
	if err != nil {
		t.Fatal(err)
	}

	admin := &fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}}
	s.SetLiveKitAdmin(admin)

	return s, admin, alice, bob, chat.ID
}

func verifyGroupCallToken(t *testing.T, raw, secret string) (*auth.APIKeyTokenVerifier, *auth.ClaimGrants) {
	t.Helper()

	verifier, err := auth.ParseAPIToken(raw)
	if err != nil {
		t.Fatal(err)
	}
	_, grants, err := verifier.Verify(secret)
	if err != nil {
		t.Fatal(err)
	}

	return verifier, grants
}

func TestJoinGroupCallRejectsBotMember(t *testing.T) {
	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{Enabled: true, URL: "wss://livekit.example.com", APIKey: "k", APISecret: "s"}
	ctx := context.Background()

	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	bot, err := s.store.CreateUser(ctx, "bot@test.local", "bot", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.store.DB().Model(&model.User{}).Where("id = ?", bot.ID).Update("is_bot", true).Error; err != nil {
		t.Fatal(err)
	}

	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{bot.ID}, "")
	if err != nil {
		t.Fatal(err)
	}
	s.SetLiveKitAdmin(&fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}})

	if _, err := s.JoinGroupCall(ctx, alice.ID, chat.ID); !errors.Is(err, ErrGroupCallBotMember) {
		t.Fatalf("error = %v, want ErrGroupCallBotMember", err)
	}
}

func TestJoinGroupCallAllowsRemoteMembersAndHidesAvatar(t *testing.T) {
	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	ctx := context.Background()
	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.store.DB().Model(&model.User{}).Where("id = ?", alice.ID).
		Update("avatar_file_id", "avatar-1").Error; err != nil {
		t.Fatal(err)
	}
	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	s.SetLiveKitAdmin(&fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}})

	join, err := s.JoinGroupCall(ctx, alice.ID, chat.ID)
	if err != nil {
		t.Fatal(err)
	}
	_, grants := verifyGroupCallToken(t, join.Token, s.cfg.LiveKit.APISecret)
	var metadata groupCallTokenMetadata
	if err := json.Unmarshal([]byte(grants.Metadata), &metadata); err != nil {
		t.Fatal(err)
	}
	if metadata.AvatarURL != "" {
		t.Fatalf("avatar = %q, want empty for a federated group", metadata.AvatarURL)
	}
}

func TestJoinGroupCallRejoinWithStaleSnapshot(t *testing.T) {
	s, admin, alice, bob, chatID := newGroupCallService(t)
	ctx := context.Background()

	first, err := s.JoinGroupCall(ctx, alice.ID, chatID)
	if err != nil {
		t.Fatal(err)
	}
	admin.rooms["chat:"+chatID] = []calls.LiveKitParticipant{
		{Identity: alice.ID}, {Identity: bob.ID},
	}
	// A concurrent join can overwrite the snapshot with its own id after this
	// user already persisted theirs. The SFU knows the truth, so the rejoin
	// must still refresh the token.
	if err := s.store.UpdateGroupCallParticipants(ctx, first.Call.ID, []string{bob.ID}, 2); err != nil {
		t.Fatal(err)
	}

	rejoin, err := s.JoinGroupCall(ctx, alice.ID, chatID)
	if err != nil {
		t.Fatalf("rejoin = %v", err)
	}
	if rejoin.Call.ID != first.Call.ID {
		t.Fatalf("rejoin created call %q, want %q", rejoin.Call.ID, first.Call.ID)
	}
}

func TestJoinGroupCallRejectsUserInAnotherGroupCall(t *testing.T) {
	s, admin, alice, bob, chatID := newGroupCallService(t)
	ctx := context.Background()

	second, err := s.store.CreateGroupChat(ctx, "second", alice.ID, []string{bob.ID}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	admin.rooms["chat:"+chatID] = []calls.LiveKitParticipant{{Identity: alice.ID}}

	if _, err := s.JoinGroupCall(ctx, alice.ID, second.ID); !errors.Is(err, calls.ErrBusyCaller) {
		t.Fatalf("second group join = %v, want ErrBusyCaller", err)
	}
}

func TestJoinGroupCallRejoinRejectsAnotherLiveCall(t *testing.T) {
	s, admin, alice, bob, firstChatID := newGroupCallService(t)
	ctx := context.Background()

	second, err := s.store.CreateGroupChat(ctx, "second", alice.ID, []string{bob.ID}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.JoinGroupCall(ctx, alice.ID, firstChatID); err != nil {
		t.Fatal(err)
	}
	// The first room's SFU entry disappears while its call row stays active;
	// that must not make a second call look free once the user is in it.
	delete(admin.rooms, "chat:"+firstChatID)

	if _, err := s.JoinGroupCall(ctx, alice.ID, second.ID); err != nil {
		t.Fatalf("second join = %v", err)
	}
	admin.rooms["chat:"+second.ID] = []calls.LiveKitParticipant{{Identity: alice.ID}}

	// The snapshot of the first call still names the user, but they are in the
	// second call now: the refreshed first token must be refused.
	if _, err := s.JoinGroupCall(ctx, alice.ID, firstChatID); !errors.Is(err, calls.ErrBusyCaller) {
		t.Fatalf("rejoin = %v, want ErrBusyCaller", err)
	}
}

func TestJoinGroupCallConcurrentCreateNotifiesOnce(t *testing.T) {
	s, _, alice, bob, chatID := newGroupCallService(t)
	// The in-memory SQLite database is per connection. Pinning the pool to one
	// connection lets the two goroutines share the same tables.
	sqlDB, err := s.store.DB().DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	sqlDB.SetMaxIdleConns(1)

	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	start := make(chan struct{})
	errs := make([]error, 2)
	var wg sync.WaitGroup
	for index, user := range []*model.User{alice, bob} {
		wg.Add(1)
		go func(index int, userID string) {
			defer wg.Done()
			<-start
			_, errs[index] = s.JoinGroupCall(ctx, userID, chatID)
		}(index, user.ID)
	}
	close(start)
	wg.Wait()

	for index, err := range errs {
		if err != nil {
			t.Fatalf("join %d = %v", index, err)
		}
	}
	var started int
	for _, event := range recorder.all() {
		if event.UserID == alice.ID && event.Event.Event == eventGroupCallStarted {
			started++
		}
	}
	if started != 1 {
		t.Fatalf("group_call_started for the starter = %d, want 1", started)
	}
}

func TestJoinGroupCallIncludesAvatarForLocalGroup(t *testing.T) {
	s, _, alice, _, chatID := newGroupCallService(t)
	ctx := context.Background()

	if err := s.store.DB().Model(&model.User{}).Where("id = ?", alice.ID).
		Update("avatar_file_id", "avatar-1").Error; err != nil {
		t.Fatal(err)
	}

	join, err := s.JoinGroupCall(ctx, alice.ID, chatID)
	if err != nil {
		t.Fatal(err)
	}
	_, grants := verifyGroupCallToken(t, join.Token, s.cfg.LiveKit.APISecret)
	var metadata groupCallTokenMetadata
	if err := json.Unmarshal([]byte(grants.Metadata), &metadata); err != nil {
		t.Fatal(err)
	}
	if metadata.AvatarURL != "/api/files/avatar-1" {
		t.Fatalf("avatar = %q, want the local avatar", metadata.AvatarURL)
	}
}

func TestJoinGroupCallRejoinIsIdempotent(t *testing.T) {
	s, admin, alice, _, chatID := newGroupCallService(t)
	ctx := context.Background()

	first, err := s.JoinGroupCall(ctx, alice.ID, chatID)
	if err != nil {
		t.Fatal(err)
	}
	admin.rooms["chat:"+chatID] = []calls.LiveKitParticipant{{Identity: alice.ID}}

	// The stored snapshot now names the user as a participant. A rejoin must
	// refresh the token, not reject the caller with the generic busy error.
	rejoin, err := s.JoinGroupCall(ctx, alice.ID, chatID)
	if err != nil {
		t.Fatalf("rejoin = %v", err)
	}
	if rejoin.Call.ID != first.Call.ID {
		t.Fatalf("rejoin created call %q, want %q", rejoin.Call.ID, first.Call.ID)
	}
	if rejoin.Call.ParticipantCount != 1 {
		t.Fatalf("participant count = %d, want 1", rejoin.Call.ParticipantCount)
	}
}

func TestJoinGroupCallCreatesOnceAndReturnsToken(t *testing.T) {
	s, admin, alice, bob, chatID := newGroupCallService(t)
	ctx := context.Background()

	first, err := s.JoinGroupCall(ctx, alice.ID, chatID)
	if err != nil {
		t.Fatal(err)
	}
	if first.Call.Status != model.GroupCallStatusActive || first.Call.Room != "chat:"+chatID {
		t.Fatalf("call = %+v", first.Call)
	}
	if first.LiveKitURL != "wss://livekit.example.com" {
		t.Fatalf("livekit url = %q", first.LiveKitURL)
	}

	verifier, grants := verifyGroupCallToken(t, first.Token, s.cfg.LiveKit.APISecret)
	if verifier.Identity() != alice.ID {
		t.Fatalf("identity = %q, want %q", verifier.Identity(), alice.ID)
	}
	if grants.Video == nil || grants.Video.Room != "chat:"+chatID {
		t.Fatalf("video grant = %+v", grants.Video)
	}

	// The first token is now used: the client connected to the SFU.
	admin.rooms["chat:"+chatID] = []calls.LiveKitParticipant{{Identity: alice.ID}}

	second, err := s.JoinGroupCall(ctx, bob.ID, chatID)
	if err != nil {
		t.Fatal(err)
	}
	if second.Call.ID != first.Call.ID {
		t.Fatalf("second join created call %q, want %q", second.Call.ID, first.Call.ID)
	}
	if second.Call.ParticipantCount != 2 {
		t.Fatalf("participant count = %d, want 2", second.Call.ParticipantCount)
	}
	verifier, _ = verifyGroupCallToken(t, second.Token, s.cfg.LiveKit.APISecret)
	if verifier.Identity() != bob.ID {
		t.Fatalf("second identity = %q", verifier.Identity())
	}

	var callsCount int64
	if err := s.store.DB().Model(&model.GroupCall{}).Count(&callsCount).Error; err != nil {
		t.Fatal(err)
	}
	if callsCount != 1 {
		t.Fatalf("stored calls = %d, want 1", callsCount)
	}
}

func TestJoinGroupCallRejectsNonGroupAndNonMember(t *testing.T) {
	s, _, alice, bob, _ := newGroupCallService(t)
	ctx := context.Background()

	private, err := s.store.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.JoinGroupCall(ctx, alice.ID, private.ID); !errors.Is(err, ErrGroupCallNotGroup) {
		t.Fatalf("private chat error = %v, want ErrGroupCallNotGroup", err)
	}

	remotePrivate := &model.Chat{
		ID:           "remote-private",
		Members:      []string{alice.ID, "carol:remote.test"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.store.CreateRemoteChat(ctx, remotePrivate); err != nil {
		t.Fatal(err)
	}
	if _, err := s.JoinGroupCall(ctx, alice.ID, remotePrivate.ID); !errors.Is(err, ErrGroupCallNotGroup) {
		t.Fatalf("remote private chat error = %v, want ErrGroupCallNotGroup", err)
	}

	carol, err := s.store.CreateUser(ctx, "carol@test.local", "carol", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{bob.ID}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.JoinGroupCall(ctx, carol.ID, chat.ID); !errors.Is(err, ErrNotParticipant) {
		t.Fatalf("non-member error = %v, want ErrNotParticipant", err)
	}
}

func TestJoinGroupCallEnforcesCapAndAllowsSameIdentity(t *testing.T) {
	s, admin, alice, bob, chatID := newGroupCallService(t)
	ctx := context.Background()
	room := "chat:" + chatID

	full := make([]calls.LiveKitParticipant, 0, 16)
	for range 16 {
		full = append(full, calls.LiveKitParticipant{Identity: bob.ID})
	}
	admin.rooms[room] = full

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); !errors.Is(err, ErrGroupCallFull) {
		t.Fatalf("error = %v, want ErrGroupCallFull", err)
	}

	// The same identity reconnecting must not be rejected by its own seat.
	full[0] = calls.LiveKitParticipant{Identity: alice.ID}
	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatalf("rejoin of a connected identity failed: %v", err)
	}
}

func TestJoinGroupCallRekeyByEarliestParticipant(t *testing.T) {
	s, admin, alice, bob, chatID := newGroupCallService(t)
	ctx := context.Background()
	room := "chat:" + chatID

	now := time.Now().UTC()
	admin.rooms[room] = []calls.LiveKitParticipant{
		{Identity: bob.ID, JoinedAt: now.Add(-time.Minute)},
		{Identity: "carol:localhost:8080", JoinedAt: now},
	}

	join, err := s.JoinGroupCall(ctx, alice.ID, chatID)
	if err != nil {
		t.Fatal(err)
	}
	if join.Call.RekeyBy != bob.ID {
		t.Fatalf("rekeyBy = %q, want the earliest participant %q", join.Call.RekeyBy, bob.ID)
	}
}

func TestJoinGroupCallUnavailableWhenDisabled(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	s.SetLiveKitAdmin(&fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}})

	if _, err := s.JoinGroupCall(ctx, alice.ID, chat.ID); !errors.Is(err, ErrGroupCallUnavailable) {
		t.Fatalf("error = %v, want ErrGroupCallUnavailable", err)
	}
}

func TestJoinGroupCallFailsWhenLiveKitIsDown(t *testing.T) {
	s, admin, alice, _, chatID := newGroupCallService(t)
	ctx := context.Background()
	admin.err = errLiveKitDown

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err == nil {
		t.Fatal("join succeeded while the SFU was unreachable")
	}

	var count int64
	if err := s.store.DB().Model(&model.GroupCall{}).Count(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("stored calls = %d, want 0", count)
	}
}

func TestPutGroupCallKeyStaleAndBroadcast(t *testing.T) {
	s, _, alice, bob, chatID := newGroupCallService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}

	join, ok := s.store.GetActiveGroupCall(ctx, chatID)
	if !ok {
		t.Fatal("call is not active")
	}

	v1 := `[{"deviceId":"device-1","ciphertext":"a"}]`
	if err := s.PutGroupCallKey(ctx, alice.ID, join.ID, 1, v1); err != nil {
		t.Fatal(err)
	}
	if err := s.PutGroupCallKey(ctx, alice.ID, join.ID, 2, v1); err != nil {
		t.Fatal(err)
	}
	if err := s.PutGroupCallKey(ctx, alice.ID, join.ID, 1, v1); !errors.Is(err, ErrGroupCallKeyStale) {
		t.Fatalf("stale error = %v", err)
	}

	latest, err := s.LatestGroupCallKey(ctx, bob.ID, join.ID)
	if err != nil {
		t.Fatal(err)
	}
	if latest.Version != 2 || latest.Envelopes != v1 {
		t.Fatalf("latest = %+v", latest)
	}

	keyEvents := 0
	for _, event := range recorder.all() {
		if event.Event.Event == eventGroupCallKey {
			keyEvents++
		}
	}
	if keyEvents != 4 {
		t.Fatalf("key events = %d, want one per member per published version", keyEvents)
	}
}

func TestPutGroupCallKeyRequiresMembership(t *testing.T) {
	s, _, alice, _, chatID := newGroupCallService(t)
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	call, _ := s.store.GetActiveGroupCall(ctx, chatID)

	carol, err := s.store.CreateUser(ctx, "carol@test.local", "carol", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.PutGroupCallKey(ctx, carol.ID, call.ID, 1, "[]"); !errors.Is(err, ErrNotParticipant) {
		t.Fatalf("outsider error = %v", err)
	}
	if err := s.PutGroupCallKey(ctx, alice.ID, "missing", 1, "[]"); !errors.Is(err, ErrGroupCallNotFound) {
		t.Fatalf("missing call error = %v", err)
	}
	if _, err := s.LatestGroupCallKey(ctx, carol.ID, call.ID); !errors.Is(err, ErrNotParticipant) {
		t.Fatalf("latest outsider error = %v", err)
	}

	if _, ok := s.store.EndGroupCall(ctx, call.ID, "empty", time.Now().UTC()); !ok {
		t.Fatal("end failed")
	}
	if err := s.PutGroupCallKey(ctx, alice.ID, call.ID, 1, "[]"); !errors.Is(err, ErrGroupCallNotActive) {
		t.Fatalf("ended call error = %v", err)
	}
}

func TestPutGroupCallKeyValidatesEnvelopes(t *testing.T) {
	s, _, alice, _, chatID := newGroupCallService(t)
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	call, _ := s.store.GetActiveGroupCall(ctx, chatID)

	cases := map[string]string{
		"not json":       "not-json",
		"object":         `{"version":1}`,
		"too large":      `["` + strings.Repeat("a", maxGroupCallEnvelopes) + `"]`,
		"empty string":   "",
		"trailing comma": `[{"a":1},]`,
	}
	for name, envelopes := range cases {
		if err := s.PutGroupCallKey(ctx, alice.ID, call.ID, 1, envelopes); !errors.Is(err, ErrInvalidGroupCallEnvelopes) {
			t.Errorf("%s error = %v", name, err)
		}
	}

	if err := s.PutGroupCallKey(ctx, alice.ID, call.ID, 0, "[]"); !errors.Is(err, ErrInvalidGroupCallEnvelopes) {
		t.Fatalf("version 0 error = %v", err)
	}
	if err := s.PutGroupCallKey(ctx, alice.ID, call.ID, 1, "[]"); err != nil {
		t.Fatalf("empty array must be accepted: %v", err)
	}
}

func TestLatestGroupCallKeyBeforeFirstVersion(t *testing.T) {
	s, _, alice, _, chatID := newGroupCallService(t)
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	call, _ := s.store.GetActiveGroupCall(ctx, chatID)

	if _, err := s.LatestGroupCallKey(ctx, alice.ID, call.ID); !errors.Is(err, ErrGroupCallKeyNotFound) {
		t.Fatalf("error = %v, want ErrGroupCallKeyNotFound", err)
	}
}

func TestGroupCallForChatReturnsLiveView(t *testing.T) {
	s, admin, alice, bob, chatID := newGroupCallService(t)
	ctx := context.Background()

	if view, found, err := s.GroupCallForChat(ctx, alice.ID, chatID); err != nil || found || view != nil {
		t.Fatalf("chat without a call = %+v, %v, %v", view, found, err)
	}
	if _, _, err := s.GroupCallForChat(ctx, alice.ID, "missing"); !errors.Is(err, ErrChatNotFound) {
		t.Fatalf("missing chat error = %v", err)
	}

	join, err := s.JoinGroupCall(ctx, alice.ID, chatID)
	if err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC()
	admin.rooms["chat:"+chatID] = []calls.LiveKitParticipant{
		{Identity: bob.ID, JoinedAt: now.Add(-time.Minute)},
		{Identity: alice.ID, JoinedAt: now},
	}

	view, found, err := s.GroupCallForChat(ctx, bob.ID, chatID)
	if err != nil {
		t.Fatal(err)
	}
	if !found || view == nil || view.ID != join.Call.ID || view.ParticipantCount != 2 || view.RekeyBy != bob.ID {
		t.Fatalf("view = %+v, found=%v", view, found)
	}

	carol, err := s.store.CreateUser(ctx, "carol@test.local", "carol", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.GroupCallForChat(ctx, carol.ID, chatID); !errors.Is(err, ErrNotParticipant) {
		t.Fatalf("outsider error = %v", err)
	}
}

func TestGroupCallByIDReturnsEndedCallToMembersOnly(t *testing.T) {
	s, _, alice, bob, chatID := newGroupCallService(t)
	ctx := context.Background()

	join, err := s.JoinGroupCall(ctx, alice.ID, chatID)
	if err != nil {
		t.Fatal(err)
	}
	call, ok := s.store.GetActiveGroupCall(ctx, chatID)
	if !ok {
		t.Fatal("call is not active")
	}
	if _, ok := s.store.EndGroupCall(ctx, call.ID, "empty", time.Now().UTC()); !ok {
		t.Fatal("end failed")
	}

	view, err := s.GroupCallByID(ctx, bob.ID, join.Call.ID)
	if err != nil {
		t.Fatal(err)
	}
	if view.Status != model.GroupCallStatusEnded || view.EndReason != "empty" {
		t.Fatalf("view = %+v", view)
	}

	carol, err := s.store.CreateUser(ctx, "carol@test.local", "carol", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.GroupCallByID(ctx, carol.ID, join.Call.ID); !errors.Is(err, ErrNotParticipant) {
		t.Fatalf("outsider error = %v", err)
	}
	if _, err := s.GroupCallByID(ctx, alice.ID, "missing"); !errors.Is(err, ErrGroupCallNotFound) {
		t.Fatalf("missing call error = %v", err)
	}
}

func TestChatViewCarriesActiveGroupCall(t *testing.T) {
	s, _, alice, bob, chatID := newGroupCallService(t)
	ctx := context.Background()

	chat, ok := s.store.GetChat(ctx, chatID)
	if !ok {
		t.Fatal("chat not found")
	}

	view := s.ChatViewFor(ctx, chat, bob.ID)
	if view.ActiveGroupCall != nil {
		t.Fatalf("call before join = %+v", view.ActiveGroupCall)
	}

	join, err := s.JoinGroupCall(ctx, alice.ID, chatID)
	if err != nil {
		t.Fatal(err)
	}

	view = s.ChatViewFor(ctx, chat, bob.ID)
	if view.ActiveGroupCall == nil || view.ActiveGroupCall.ID != join.Call.ID {
		t.Fatalf("active call in view = %+v", view.ActiveGroupCall)
	}

	call, _ := s.store.GetActiveGroupCall(ctx, chatID)
	if _, ok := s.store.EndGroupCall(ctx, call.ID, "empty", time.Now().UTC()); !ok {
		t.Fatal("end failed")
	}
	view = s.ChatViewFor(ctx, chat, bob.ID)
	if view.ActiveGroupCall != nil {
		t.Fatalf("ended call still in view = %+v", view.ActiveGroupCall)
	}
}

// markGroupParticipant puts one user into the live SFU room of the test.
func markGroupParticipant(admin *fakeLiveKitAdmin, chatID, userID string) {
	room := liveKitRoom(chatID)
	admin.rooms[room] = append(admin.rooms[room], calls.LiveKitParticipant{Identity: userID})
}

func TestStartCallRejectsUserInGroupCall(t *testing.T) {
	s, admin, alice, bob, groupChatID := newGroupCallService(t)
	s.SetCallManager(calls.NewManager(nil))
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, groupChatID); err != nil {
		t.Fatal(err)
	}
	markGroupParticipant(admin, groupChatID, alice.ID)

	privateChat, err := s.store.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := s.StartCall(ctx, alice.ID, privateChat.ID, "offer"); !errors.Is(err, calls.ErrBusyCaller) {
		t.Fatalf("error = %v, want ErrBusyCaller", err)
	}
}

func TestStartCallRejectsCalleeInGroupCall(t *testing.T) {
	s, admin, alice, bob, groupChatID := newGroupCallService(t)
	s.SetCallManager(calls.NewManager(nil))
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, bob.ID, groupChatID); err != nil {
		t.Fatal(err)
	}
	markGroupParticipant(admin, groupChatID, bob.ID)

	privateChat, err := s.store.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := s.StartCall(ctx, alice.ID, privateChat.ID, "offer"); !errors.Is(err, calls.ErrBusyCallee) {
		t.Fatalf("error = %v, want ErrBusyCallee", err)
	}
}

func TestJoinGroupCallRejectsUserInDirectCall(t *testing.T) {
	s, _, alice, bob, groupChatID := newGroupCallService(t)
	s.SetCallManager(calls.NewManager(nil))
	ctx := context.Background()

	privateChat, err := s.store.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.StartCall(ctx, alice.ID, privateChat.ID, "offer"); err != nil {
		t.Fatal(err)
	}

	if _, err := s.JoinGroupCall(ctx, alice.ID, groupChatID); !errors.Is(err, calls.ErrBusyCaller) {
		t.Fatalf("error = %v, want ErrBusyCaller", err)
	}
}

// A call that was created while the callee was free can still ring when the
// callee joins a group call: accepting it must be refused.
func TestAcceptCallRejectsUserInGroupCall(t *testing.T) {
	s, admin, alice, bob, groupChatID := newGroupCallService(t)
	s.SetCallManager(calls.NewManager(nil))
	ctx := context.Background()

	privateChat, err := s.store.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	call, err := s.calls.CreateCall(alice.ID, bob.ID, privateChat.ID, "offer")
	if err != nil {
		t.Fatal(err)
	}

	// JoinGroupCall itself refuses a user with a ringing call, so the race
	// is simulated by creating the group call row and the SFU participant
	// directly.
	if _, _, err := s.store.CreateGroupCall(ctx, groupChatID, bob.ID, "group-call", "card"); err != nil {
		t.Fatal(err)
	}
	markGroupParticipant(admin, groupChatID, bob.ID)

	if _, err := s.AcceptCall(ctx, bob.ID, call.ID, "answer"); !errors.Is(err, calls.ErrBusyCaller) {
		t.Fatalf("error = %v, want ErrBusyCaller", err)
	}
}

func TestFederatedInviteRejectsCalleeInGroupCall(t *testing.T) {
	s, admin, _, bob, groupChatID := newGroupCallService(t)
	s.SetCallManager(calls.NewManager(nil))
	s.SetFederationClient(&fakeFed{})
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, bob.ID, groupChatID); err != nil {
		t.Fatal(err)
	}
	markGroupParticipant(admin, groupChatID, bob.ID)

	privateChat, err := s.store.CreateChat(ctx, bob.ID, "carol:remote.test", "remote.test")
	if err != nil {
		t.Fatal(err)
	}

	err = s.HandleFederatedInvite(ctx, "remote.test", "fed-1", privateChat.ID, "carol:remote.test", bob.ID, "offer", nil)
	if !errors.Is(err, calls.ErrBusyCallee) {
		t.Fatalf("error = %v, want ErrBusyCallee", err)
	}
}

func TestJoinGroupCallRejectsRingingFederatedCall(t *testing.T) {
	s, _, _, bob, groupChatID := newGroupCallService(t)
	s.SetCallManager(calls.NewManager(nil))
	s.SetFederationClient(&fakeFed{})
	ctx := context.Background()

	privateChat, err := s.store.CreateChat(ctx, bob.ID, "carol:remote.test", "remote.test")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.HandleFederatedInvite(ctx, "remote.test", "fed-2", privateChat.ID, "carol:remote.test", bob.ID, "offer", nil); err != nil {
		t.Fatal(err)
	}

	if _, err := s.JoinGroupCall(ctx, bob.ID, groupChatID); !errors.Is(err, calls.ErrBusyCaller) {
		t.Fatalf("error = %v, want ErrBusyCaller", err)
	}
}

func TestAcceptFederatedCallRejectsUserInGroupCall(t *testing.T) {
	s, admin, _, bob, groupChatID := newGroupCallService(t)
	s.SetCallManager(calls.NewManager(nil))
	s.SetFederationClient(&fakeFed{})
	ctx := context.Background()

	privateChat, err := s.store.CreateChat(ctx, bob.ID, "carol:remote.test", "remote.test")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.HandleFederatedInvite(ctx, "remote.test", "fed-3", privateChat.ID, "carol:remote.test", bob.ID, "offer", nil); err != nil {
		t.Fatal(err)
	}

	// The callee enters a group call after the invite was sent; simulating
	// the membership directly keeps the invite path itself out of the way.
	if _, _, err := s.store.CreateGroupCall(ctx, groupChatID, bob.ID, "group-fed", "card"); err != nil {
		t.Fatal(err)
	}
	markGroupParticipant(admin, groupChatID, bob.ID)

	if _, err := s.AcceptCall(ctx, bob.ID, "fed-3", "answer"); !errors.Is(err, calls.ErrBusyCaller) {
		t.Fatalf("error = %v, want ErrBusyCaller", err)
	}
}

func TestReplicaCallUsesStoredParticipantsAndBusyCheck(t *testing.T) {
	ctx := context.Background()
	s, replica := newReplicaCallService(t, ctx)

	view := s.groupCallViewWithLive(ctx, replica)
	if view.ParticipantCount != 1 || !slices.Equal(view.ParticipantIDs, []string{"bob:remote.test"}) {
		t.Fatalf("view = %+v", view)
	}
	if !s.userInGroupCall(ctx, "bob:remote.test") {
		t.Fatal("replica participant must count as busy")
	}
	if s.userInGroupCall(ctx, "carol:remote.test") {
		t.Fatal("an SFU participant missing from the replica snapshot must not be busy")
	}
}

func TestAttachGroupCallViewsUsesReplicaSnapshot(t *testing.T) {
	ctx := context.Background()
	s, replica := newReplicaCallService(t, ctx)
	messages := []model.Message{{
		ID: "card-replica", ChatID: replica.ChatID,
		Kind: model.MessageKindGroupCall, CallID: replica.ID,
	}}

	s.attachGroupCallViews(ctx, messages)

	if messages[0].GroupCall == nil {
		t.Fatal("the card has no call view")
	}
	view := messages[0].GroupCall
	if view.ParticipantCount != 1 || !slices.Equal(view.ParticipantIDs, []string{"bob:remote.test"}) {
		t.Fatalf("view = %+v", view)
	}
}

func TestAttachGroupCallViewsUsesLiveCountForLocalCall(t *testing.T) {
	s, admin, alice, bob, chatID := newGroupCallService(t)
	ctx := context.Background()

	call, _, err := s.store.CreateGroupCall(ctx, chatID, alice.ID, "call-local", "card-local")
	if err != nil {
		t.Fatal(err)
	}
	admin.rooms[liveKitRoom(chatID)] = []calls.LiveKitParticipant{
		{Identity: alice.ID},
		{Identity: bob.ID},
	}

	messages := []model.Message{{
		ID: "card-local", ChatID: chatID,
		Kind: model.MessageKindGroupCall, CallID: call.ID,
	}}
	s.attachGroupCallViews(ctx, messages)

	if messages[0].GroupCall == nil || messages[0].GroupCall.ParticipantCount != 2 {
		t.Fatalf("view = %+v", messages[0].GroupCall)
	}
}

func TestReplicaBusyCheckRequiresChatMembership(t *testing.T) {
	ctx := context.Background()

	t.Run("chat row is gone", func(t *testing.T) {
		s := newTestService(t)
		replica := &model.GroupCall{
			ID: "call-orphan", ChatID: "missing-chat", Room: "chat:missing-chat",
			StartedBy: "bob:remote.test", StartedAt: time.Now().UTC(),
			Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
			ParticipantIDs: []string{"bob:remote.test"},
		}
		if err := s.store.UpsertFederatedGroupCall(ctx, replica); err != nil {
			t.Fatal(err)
		}

		if s.userInGroupCall(ctx, "bob:remote.test") {
			t.Fatal("a replica without its chat row must not make anyone busy")
		}
	})

	t.Run("user is not a member", func(t *testing.T) {
		s, replica := newReplicaCallService(t, ctx)
		replica.ParticipantIDs = []string{"erin:remote.test"}
		if err := s.store.UpsertFederatedGroupCall(ctx, replica); err != nil {
			t.Fatal(err)
		}

		if s.userInGroupCall(ctx, "erin:remote.test") {
			t.Fatal("a replica must not make a non-member busy")
		}
	})
}

func TestReplicaBusyCheckAcceptsLocalParticipant(t *testing.T) {
	ctx := context.Background()
	s, replica := newReplicaCallService(t, ctx)

	replica.ParticipantIDs = []string{"alice:localhost:8080"}
	if err := s.store.UpsertFederatedGroupCall(ctx, replica); err != nil {
		t.Fatal(err)
	}

	if !s.userInGroupCall(ctx, "alice:localhost:8080") {
		t.Fatal("a local participant of a replica must count as busy")
	}
}

func TestReplicaBusyCheckWorksWithoutLiveKit(t *testing.T) {
	ctx := context.Background()
	s, _ := newReplicaCallService(t, ctx)
	s.cfg.LiveKit.Enabled = false

	if !s.userInGroupCall(ctx, "bob:remote.test") {
		t.Fatal("a replica must keep its participants busy without a local SFU")
	}
}

// newReplicaCallService builds a chat whose call is owned by remote.test. The
// local SFU knows two participants the replica snapshot does not list, so a
// test can tell whether a read went to the SFU or to the stored snapshot.
//
//nolint:revive // test helpers keep *testing.T first, matching the other fixtures.
func newReplicaCallService(t *testing.T, ctx context.Context) (*Service, *model.GroupCall) {
	t.Helper()

	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	s.SetLiveKitAdmin(&fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{
		"chat:chat-replica": {
			{Identity: "carol:remote.test"},
			{Identity: "dave:remote.test"},
		},
	}})

	chat := &model.Chat{
		ID: "chat-replica", Type: chatTypeGroup, Name: "team",
		Members: []string{
			"alice:localhost:8080", "bob:remote.test",
			"carol:remote.test", "dave:remote.test",
		},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}

	replica := &model.GroupCall{
		ID: "call-replica", ChatID: chat.ID, Room: "chat:" + chat.ID,
		StartedBy: "bob:remote.test", StartedAt: time.Now().UTC(),
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"bob:remote.test"},
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, replica); err != nil {
		t.Fatal(err)
	}

	return s, replica
}

func TestGroupCallMembershipChangedIgnoresReplica(t *testing.T) {
	ctx := context.Background()
	s, replica := newReplicaCallService(t, ctx)
	recorder := &eventRecorder{}
	s.events = recorder

	s.groupCallMembershipChanged(ctx, replica.ChatID)

	if events := recorder.all(); len(events) != 0 {
		t.Fatalf("events = %+v, want none for a replica", events)
	}

	stored, ok := s.store.GetGroupCall(ctx, replica.ID)
	if !ok || !slices.Equal(stored.ParticipantIDs, []string{"bob:remote.test"}) {
		t.Fatalf("replica snapshot was overwritten: %+v", stored)
	}
}

func TestRemoveChatMemberSkipsReplicaSFU(t *testing.T) {
	ctx := context.Background()
	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	admin := &fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}}
	s.SetLiveKitAdmin(admin)

	chat := &model.Chat{
		ID: "chat-replica", Type: chatTypeGroup,
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: time.Now().UTC(),
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"alice:localhost:8080", "bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	if _, err := s.RemoveChatMember(ctx, chat.ID, "alice:localhost:8080", "alice:localhost:8080"); err != nil {
		t.Fatal(err)
	}
	if len(admin.removed) != 0 {
		t.Fatalf("a replica touched the local SFU: %v", admin.removed)
	}
}

func TestRemoveChatMemberRemovesLocalCallParticipant(t *testing.T) {
	s, admin, alice, bob, chatID := newGroupCallService(t)
	ctx := context.Background()

	if _, err := s.JoinGroupCall(ctx, alice.ID, chatID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RemoveChatMember(ctx, chatID, bob.ID, alice.ID); err != nil {
		t.Fatal(err)
	}

	want := liveKitRoom(chatID) + "/" + bob.ID
	if !slices.Contains(admin.removed, want) {
		t.Fatalf("removed = %v, want %q", admin.removed, want)
	}
}

func newReplicaDeleteService(t *testing.T) (*Service, *fakeLiveKitAdmin, *model.Chat) {
	t.Helper()

	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	admin := &fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}}
	s.SetLiveKitAdmin(admin)

	chat := &model.Chat{
		ID: "chat-replica", Type: chatTypeGroup, Name: "team",
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.store.CreateRemoteChat(context.Background(), chat); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(context.Background(), &model.GroupCall{
		ID: "call-replica", ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: "bob:remote.test", StartedAt: time.Now().UTC(),
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	return s, admin, chat
}

func TestDeleteChatDoesNotCloseReplicaRoom(t *testing.T) {
	s, admin, chat := newReplicaDeleteService(t)

	if err := s.DeleteChat(context.Background(), chat); err != nil {
		t.Fatal(err)
	}
	if len(admin.closed) != 0 {
		t.Fatalf("closed rooms = %v, want none for a replica", admin.closed)
	}
}

func TestAdminDeleteChatDoesNotCloseReplicaRoom(t *testing.T) {
	s, admin, chat := newReplicaDeleteService(t)
	ctx := context.Background()

	if _, err := s.store.CreateUser(ctx, "admin@test.local", "admin", "localhost:8080", time.Hour); err != nil {
		t.Fatal(err)
	}
	if err := s.store.AdminSetUserAdmin(ctx, "admin:localhost:8080", true, nil); err != nil {
		t.Fatal(err)
	}

	if err := s.AdminDeleteChat(ctx, "admin:localhost:8080", chat.ID); err != nil {
		t.Fatal(err)
	}
	if len(admin.closed) != 0 {
		t.Fatalf("closed rooms = %v, want none for a replica", admin.closed)
	}
}

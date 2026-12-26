package service

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

var errUnexpectedFederation = errors.New("unexpected federation request")

type channelFederationClient struct {
	card     FederatedChannelCard
	snapshot FederatedChannelSnapshot
	requests []string
	bodies   []any
}

func (f *channelFederationClient) URL(remoteServer, path string) string {
	return "https://" + remoteServer + path
}

func (f *channelFederationClient) Request(_ context.Context, _, urlStr string, body any) ([]byte, error) {
	f.requests = append(f.requests, urlStr)
	f.bodies = append(f.bodies, body)
	if strings.Contains(urlStr, "/api/federated/channels/by-handle/") {
		return json.Marshal(map[string]any{"channel": f.card})
	}
	if strings.Contains(urlStr, "/api/federated/channels/subscribe") {
		return json.Marshal(map[string]any{"channel": f.snapshot})
	}

	return nil, errUnexpectedFederation
}

func TestRemoteChannelCardAndSubscription(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	client := &channelFederationClient{
		card: FederatedChannelCard{
			ChatID:         "chan-remote",
			Name:           "Remote News",
			Description:    "from remote",
			EncryptionMode: ChannelModeServer,
			Username:       "news",
			OwnerID:        "owner:remote.test",
			MemberCount:    3,
			CreatedAt:      time.Now().UTC(),
		},
		snapshot: FederatedChannelSnapshot{
			ChatID:         "chan-remote",
			Name:           "Remote News",
			OwnerID:        "owner:remote.test",
			Description:    "from remote",
			EncryptionMode: ChannelModeServer,
			Username:       "news",
			Members:        []string{"owner:remote.test", alice.ID},
			CreatedAt:      time.Now().UTC(),
		},
	}
	s.SetFederationClient(client)

	card, err := s.GetChannelByHandle(ctx, alice.ID, "news@remote.test")
	if err != nil {
		t.Fatalf("GetChannelByHandle: %v", err)
	}
	if card.ID != "chan-remote" || !card.HostedRemotely || card.Username != "news@remote.test" || card.Name != "Remote News" {
		t.Fatalf("remote card = %+v", card)
	}

	view, err := s.SubscribeChannelByHandle(ctx, alice.ID, "news@remote.test")
	if err != nil {
		t.Fatalf("SubscribeChannelByHandle: %v", err)
	}
	if view.ID != "chan-remote" || view.MyRole != "subscriber" || view.Username != "news@remote.test" {
		t.Fatalf("subscribed view = %+v", view)
	}
	chat, ok := s.repos.Chats.GetChat(ctx, "chan-remote")
	if !ok || chat.Type != chatTypeChannel || chat.RemoteServer != "remote.test" || chat.Roles[alice.ID] != "subscriber" {
		t.Fatalf("replica = %+v ok=%v", chat, ok)
	}
	url := client.requests[len(client.requests)-1]
	if !strings.HasSuffix(url, "/api/federated/channels/subscribe") {
		t.Fatalf("subscribe request = %s", url)
	}
	body, _ := client.bodies[len(client.bodies)-1].(map[string]any)
	if body["handle"] != "news" || body["userId"] != alice.ID {
		t.Fatalf("subscribe body = %#v", body)
	}

	// The replica is now resolvable locally without another remote call.
	before := len(client.requests)
	local, err := s.GetChannelByHandle(ctx, alice.ID, "news@remote.test")
	if err != nil || local.ID != "chan-remote" || len(client.requests) != before {
		t.Fatalf("local replica lookup = %+v err=%v requests=%d/%d", local, err, len(client.requests), before)
	}
}

func TestSubscribeLocalPublicChannelByHandle(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "owner@test.local", "owner", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	sub, err := s.repos.Users.CreateUser(ctx, "sub@test.local", "sub", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.repos.Chats.CreateChannel(ctx, "News", owner.ID, "daily", ChannelModeServer, "news"); err != nil {
		t.Fatal(err)
	}

	view, err := s.SubscribeChannelByHandle(ctx, sub.ID, "news")
	if err != nil {
		t.Fatalf("SubscribeChannelByHandle local: %v", err)
	}
	if view.MyRole != "subscriber" || view.Name != "News" {
		t.Fatalf("local subscribe view = %+v", view)
	}
	again, err := s.SubscribeChannelByHandle(ctx, sub.ID, "news")
	if err != nil || again.MyRole != "subscriber" {
		t.Fatalf("idempotent local subscribe = %+v err=%v", again, err)
	}
}

func TestFederatedChannelSubscribeAddsRemoteSubscriber(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	rec := &recordingFederation{}
	s.SetFederationClient(rec)

	owner, err := s.repos.Users.CreateUser(ctx, "owner@test.local", "owner", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.repos.Chats.CreateChannel(ctx, "News", owner.ID, "daily", ChannelModeServer, "news")
	if err != nil {
		t.Fatal(err)
	}

	snapshot, err := s.SubscribeFederatedChannel(ctx, "remote.test", chat.Username, "bob:remote.test")
	if err != nil {
		t.Fatalf("SubscribeFederatedChannel: %v", err)
	}
	if !containsMember(snapshot.Members, "bob:remote.test") || snapshot.ChatID != chat.ID {
		t.Fatalf("snapshot = %+v", snapshot)
	}
	updated, ok := s.repos.Chats.GetChat(ctx, chat.ID)
	if !ok || updated.Roles["bob:remote.test"] != "subscriber" {
		t.Fatalf("owner chat after subscribe = %+v", updated)
	}
	if len(rec.recorded()) == 0 {
		t.Fatal("owner did not replicate the channel replica to the subscriber server")
	}
}

func TestCreateFederatedChannelReplicaAndCatchup(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	snapshot := &FederatedChannelSnapshot{
		ChatID:         "chan-1",
		Name:           "News",
		OwnerID:        "owner:remote.test",
		Description:    "daily",
		EncryptionMode: ChannelModeServer,
		Username:       "news",
		Members:        []string{"owner:remote.test", alice.ID},
	}
	if _, already, err := s.CreateFederatedChannel(ctx, snapshot, "remote.test", "localhost:8080"); err != nil || already {
		t.Fatalf("CreateFederatedChannel already=%v err=%v", already, err)
	}
	chat, ok := s.repos.Chats.GetChat(ctx, "chan-1")
	if !ok || chat.Username != "news@remote.test" || chat.Description != "daily" ||
		chat.Roles[alice.ID] != "subscriber" {

		t.Fatalf("channel replica = %+v ok=%v", chat, ok)
	}

	ghost := *snapshot
	ghost.ChatID = "chan-ghost"
	ghost.Members = []string{"owner:remote.test", "ghost:localhost:8080"}
	if _, _, err := s.CreateFederatedChannel(ctx, &ghost, "remote.test", "localhost:8080"); !errors.Is(err, ErrFederatedMembersNotValid) {
		t.Fatalf("ghost channel error = %v, want ErrFederatedMembersNotValid", err)
	}

	delta := &FederatedChatDTO{
		ID:             "chan-catchup",
		Type:           chatTypeChannel,
		Name:           "Catch-up News",
		OwnerID:        "owner:remote.test",
		Members:        []string{"owner:remote.test", alice.ID},
		EncryptionMode: ChannelModeE2EE,
		Username:       "catchup",
	}
	if !s.ensureRemoteChat(ctx, "remote.test", delta) {
		t.Fatal("ensureRemoteChat rejected a valid channel report")
	}
	replica, ok := s.repos.Chats.GetChat(ctx, "chan-catchup")
	if !ok || replica.Type != chatTypeChannel || replica.Username != "catchup@remote.test" ||
		replica.EncryptionMode != ChannelModeE2EE || replica.Roles[alice.ID] != "subscriber" {

		t.Fatalf("catch-up channel replica = %+v ok=%v", replica, ok)
	}
}

func TestFederatedChannelRejectsInvalidReport(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	cases := []FederatedChatDTO{
		{ID: "bad-owner", Type: chatTypeChannel, Name: "x", OwnerID: "third:evil.test",
			Members: []string{"third:evil.test", alice.ID}},
		{ID: "bad-mode", Type: chatTypeChannel, Name: "x", OwnerID: "owner:remote.test",
			Members: []string{"owner:remote.test", alice.ID}, EncryptionMode: "plain"},
		{ID: "bad-user", Type: chatTypeChannel, Name: "x", OwnerID: "owner:remote.test",
			Members: []string{"owner:remote.test", "a?b:localhost:8080"}},
	}
	for i := range cases {
		if err := validFederatedChatReport(&cases[i], "remote.test", "localhost:8080", true); !errors.Is(err, ErrFederatedChatInvalid) {
			t.Fatalf("report %s error = %v, want ErrFederatedChatInvalid", cases[i].ID, err)
		}
	}
}

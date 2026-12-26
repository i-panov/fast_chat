package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"fast_chat/model"
)

var errPeerDown = errors.New("peer is down")

type searchFederationClient struct {
	mu       sync.Mutex
	cards    map[string][]FederatedChannelCard
	byHandle map[string]FederatedChannelCard
	down     map[string]bool
	requests []string
}

func (f *searchFederationClient) URL(remoteServer, path string) string {
	return "https://" + remoteServer + path
}

func (f *searchFederationClient) Request(_ context.Context, _, urlStr string, _ any) ([]byte, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.requests = append(f.requests, urlStr)

	parsed, err := url.Parse(urlStr)
	if err != nil {
		return nil, err
	}
	domain := parsed.Host
	if f.down[domain] {
		return nil, errPeerDown
	}
	if strings.Contains(parsed.Path, "/channels/search") {
		return json.Marshal(map[string]any{"channels": f.cards[domain]})
	}
	if strings.Contains(parsed.Path, "/channels/by-handle/") {
		handle := parsed.Path[strings.LastIndex(parsed.Path, "/")+1:]
		return json.Marshal(map[string]any{"channel": f.byHandle[handle]})
	}

	return nil, errUnexpectedFederation
}

func (f *searchFederationClient) requestLog() []string {
	f.mu.Lock()
	defer f.mu.Unlock()

	return append([]string(nil), f.requests...)
}

func TestSearchChannelsLocalAndSubscribed(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "owner@test.local", "owner", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	viewer, err := s.repos.Users.CreateUser(ctx, "viewer@test.local", "viewer", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.repos.Chats.CreateChannel(ctx, "News", owner.ID, "daily", ChannelModeServer, "news"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.repos.Chats.CreateChannel(ctx, "Secret", owner.ID, "", ChannelModeE2EE, ""); err != nil {
		t.Fatal(err)
	}

	results := s.SearchChannels(ctx, viewer.ID, "news")
	if len(results) != 1 {
		t.Fatalf("results = %+v, want one local channel", results)
	}
	got := results[0]
	if got.Name != "News" || got.Username != "news" || got.Domain != "" ||
		got.Federated || got.Subscribed || got.MemberCount != 1 || got.EncryptionMode != ChannelModeServer {

		t.Fatalf("local result = %+v", got)
	}

	if secret := s.SearchChannels(ctx, viewer.ID, "secret"); len(secret) != 0 {
		t.Fatalf("private channel leaked into search: %+v", secret)
	}
	if wildcard := s.SearchChannels(ctx, viewer.ID, "%%"); len(wildcard) != 0 {
		t.Fatalf("wildcards were not escaped: %+v", wildcard)
	}

	if _, err := s.SubscribeChannelByHandle(ctx, viewer.ID, "news"); err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	results = s.SearchChannels(ctx, viewer.ID, "news")
	if len(results) != 1 || !results[0].Subscribed || results[0].MemberCount != 2 {
		t.Fatalf("subscribed result = %+v", results)
	}
}

func TestSearchChannelsKnownPeersAndValidation(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	viewer, err := s.repos.Users.CreateUser(ctx, "viewer@test.local", "viewer", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Federation.SetPeerKey(ctx, "remote.test", "peer-key"); err != nil {
		t.Fatal(err)
	}
	// A chat with down.test makes it a known peer too; its failure must not
	// hide results from the healthy peer.
	if err := s.repos.Chats.CreateRemoteChat(ctx, &model.Chat{
		ID: "down-chat", Type: chatTypeGroup, Name: "down", RemoteServer: "down.test",
		Members: []string{viewer.ID, "x:down.test"}, CreatedAt: time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}

	client := &searchFederationClient{
		down: map[string]bool{"down.test": true},
		cards: map[string][]FederatedChannelCard{
			"remote.test": {
				{
					ChatID: "chan-remote", Name: "Remote News", Description: "from remote",
					EncryptionMode: ChannelModeServer, Username: "news",
					OwnerID: "owner:remote.test", MemberCount: 5,
				},
				{
					// A peer must not smuggle a local-looking owner or a
					// private-mode card through discovery.
					ChatID: "chan-bad-owner", Name: "Bad News",
					EncryptionMode: ChannelModeServer, Username: "bad",
					OwnerID: "owner:localhost:8080", MemberCount: 1,
				},
				{
					ChatID: "chan-private", Name: "Private News",
					EncryptionMode: ChannelModeE2EE, Username: "private",
					OwnerID: "owner:remote.test", MemberCount: 1,
				},
			},
		},
	}
	s.SetFederationClient(client)

	results := s.SearchChannels(ctx, viewer.ID, "news")
	if len(results) != 1 {
		t.Fatalf("results = %+v, want only the valid remote channel", results)
	}
	got := results[0]
	if got.ChatID != "chan-remote" || got.Name != "Remote News" ||
		got.Username != "news@remote.test" || got.Domain != "remote.test" ||
		!got.Federated || got.Subscribed || got.MemberCount != 5 {

		t.Fatalf("remote result = %+v", got)
	}
	requests := client.requestLog()
	if len(requests) != 2 {
		t.Fatalf("requests = %v, want one per known peer", requests)
	}
	for _, raw := range requests {
		if !strings.Contains(raw, "/api/federated/channels/search?q=news") {
			t.Fatalf("unexpected request %q", raw)
		}
	}
}

func TestSearchChannelsExplicitRemoteHandle(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	viewer, err := s.repos.Users.CreateUser(ctx, "viewer@test.local", "viewer", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	client := &searchFederationClient{
		byHandle: map[string]FederatedChannelCard{
			"news": {
				ChatID: "chan-remote", Name: "Remote News",
				EncryptionMode: ChannelModeServer, Username: "news",
				OwnerID: "owner:remote.test", MemberCount: 3,
			},
		},
	}
	s.SetFederationClient(client)

	results := s.SearchChannels(ctx, viewer.ID, "@news@remote.test")
	if len(results) != 1 || results[0].Username != "news@remote.test" || !results[0].Federated {
		t.Fatalf("explicit remote result = %+v", results)
	}
	requests := client.requestLog()
	if len(requests) != 1 || !strings.HasSuffix(requests[0], "/api/federated/channels/by-handle/news") {
		t.Fatalf("requests = %v", requests)
	}
}

func TestSearchChannelsDedupesSubscribedReplica(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	viewer, err := s.repos.Users.CreateUser(ctx, "viewer@test.local", "viewer", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Federation.SetPeerKey(ctx, "remote.test", "peer-key"); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, &model.Chat{
		ID: "chan-remote", Type: chatTypeChannel, Name: "Remote News",
		EncryptionMode: ChannelModeServer, Username: "news@remote.test",
		RemoteServer: "remote.test", Members: []string{"owner:remote.test", viewer.ID},
		CreatedAt: time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}
	s.SetFederationClient(&searchFederationClient{
		cards: map[string][]FederatedChannelCard{
			"remote.test": {
				{
					ChatID: "chan-remote", Name: "Remote News",
					EncryptionMode: ChannelModeServer, Username: "news",
					OwnerID: "owner:remote.test", MemberCount: 2,
				},
			},
		},
	})

	results := s.SearchChannels(ctx, viewer.ID, "news")
	if len(results) != 1 || !results[0].Subscribed || !results[0].Federated {
		t.Fatalf("deduped results = %+v", results)
	}
}

func TestSearchFederatedChannelsReturnsOnlyOwnedPublicChannels(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "owner@test.local", "owner", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.repos.Chats.CreateChannel(ctx, "News", owner.ID, "daily", ChannelModeServer, "news")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.repos.Chats.CreateChannel(ctx, "Private News", owner.ID, "", ChannelModeE2EE, ""); err != nil {
		t.Fatal(err)
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, &model.Chat{
		ID: "replica", Type: chatTypeChannel, Name: "Remote News",
		EncryptionMode: ChannelModeServer, Username: "news@peer.test",
		RemoteServer: "peer.test", Members: []string{owner.ID, "owner:peer.test"},
		CreatedAt: time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}

	cards := s.SearchFederatedChannels(ctx, "news")
	if len(cards) != 1 || cards[0].ChatID != chat.ID || cards[0].Name != "News" ||
		cards[0].MemberCount != 1 || cards[0].Username != "news" {

		t.Fatalf("federated cards = %+v", cards)
	}
	if short := s.SearchFederatedChannels(ctx, "n"); len(short) != 0 {
		t.Fatalf("short query returned %+v", short)
	}
}

package service

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"fast_chat/federation"
	"fast_chat/model"
)

// ChannelSearchResult is one public channel card returned by the discovery
// search. Username is the full handle ("news" locally, "news@domain" for a
// federated channel); Domain is empty for a local channel.
type ChannelSearchResult struct {
	ChatID         string `json:"chatId"`
	Name           string `json:"name"`
	Description    string `json:"description,omitempty"`
	Username       string `json:"username"`
	Domain         string `json:"domain,omitempty"`
	EncryptionMode string `json:"encryptionMode"`
	MemberCount    int    `json:"memberCount"`
	Federated      bool   `json:"federated"`
	Subscribed     bool   `json:"subscribed"`
}

const (
	// maxChannelSearchResults bounds the local results returned to the
	// client. Federated results share the same budget.
	maxChannelSearchResults = 50
	// maxChannelSearchPeerResults caps one peer's contribution so a single
	// server cannot dominate the aggregate answer.
	maxChannelSearchPeerResults = 10
	// maxChannelSearchPeers bounds parallel server-to-server requests made
	// for one search keystroke.
	maxChannelSearchPeers = 16
	// channelSearchPeerTimeout is the whole federation-search budget. A slow
	// or dead peer is skipped instead of blocking the local results.
	channelSearchPeerTimeout = 2 * time.Second
	// maxFederatedChannelSearchResults caps what a peer search returns to
	// another server.
	maxFederatedChannelSearchResults = 20
)

// SearchChannels finds public channels for the signed-in viewer: local
// channels, subscribed replicas, and public channels on known federation
// peers. An explicit handle@domain query resolves that one remote card.
const (
	channelSearchCacheTTL   = 30 * time.Second
	channelSearchRateLimit  = 10
	channelSearchRateWindow = time.Minute
)

type channelSearchCacheEntry struct {
	results   []ChannelSearchResult
	expiresAt time.Time
}

func (s *Service) allowChannelSearch(viewerID string) bool {
	now := time.Now()
	cutoff := now.Add(-channelSearchRateWindow)
	s.channelSearchMu.Lock()
	defer s.channelSearchMu.Unlock()
	if s.channelSearchRate == nil {
		s.channelSearchRate = make(map[string][]time.Time)
	}
	hits := s.channelSearchRate[viewerID]
	kept := hits[:0]
	for _, at := range hits {
		if at.After(cutoff) {
			kept = append(kept, at)
		}
	}
	if len(kept) >= channelSearchRateLimit {
		s.channelSearchRate[viewerID] = kept
		return false
	}
	s.channelSearchRate[viewerID] = append(kept, now)
	return true
}

func (s *Service) SearchChannels(ctx context.Context, viewerID, query string) []ChannelSearchResult {
	raw := strings.TrimSpace(query)
	if utf8.RuneCountInString(raw) < MinSearchRunes {
		return []ChannelSearchResult{}
	}
	if !s.allowChannelSearch(viewerID) {
		return []ChannelSearchResult{}
	}

	// An explicit @handle@domain (or handle@own-domain) is an exact lookup,
	// not a substring search.
	trimmedHandle := strings.TrimPrefix(raw, "@")
	if strings.Contains(trimmedHandle, "@") {
		name, domain, err := s.parseChannelHandle(raw)
		if err != nil {
			return []ChannelSearchResult{}
		}
		if result, ok := s.channelSearchByHandle(ctx, viewerID, name, domain); ok {
			return []ChannelSearchResult{result}
		}
		return []ChannelSearchResult{}
	}

	results := make([]ChannelSearchResult, 0)
	seen := make(map[string]struct{})
	add := func(result ChannelSearchResult) {
		if len(results) >= maxChannelSearchResults {
			return
		}
		key := result.Domain + "\x00" + result.ChatID
		if _, exists := seen[key]; exists {
			return
		}
		seen[key] = struct{}{}
		results = append(results, result)
	}

	for _, hit := range s.repos.Chats.SearchChannels(ctx, raw, viewerID) {
		add(channelSearchResultFromChat(hit.Chat, hit.MemberCount, hit.Subscribed))
	}
	for _, result := range s.searchPeerChannels(ctx, raw) {
		add(result)
	}

	return results
}

func channelSearchResultFromChat(chat *model.Chat, memberCount int, subscribed bool) ChannelSearchResult {
	return ChannelSearchResult{
		ChatID:         chat.ID,
		Name:           chat.Name,
		Description:    chat.Description,
		Username:       chat.Username,
		Domain:         chat.RemoteServer,
		EncryptionMode: chat.EncryptionMode,
		MemberCount:    memberCount,
		Federated:      chat.RemoteServer != "",
		Subscribed:     subscribed,
	}
}

func (s *Service) localChannelSearchResult(ctx context.Context, viewerID, username string) (ChannelSearchResult, bool) {
	chat, err := s.repos.Chats.GetChannelByUsername(ctx, username)
	if err != nil || chat.Type != chatTypeChannel {
		return ChannelSearchResult{}, false
	}
	full, err := s.repos.Chats.GetChatE(ctx, chat.ID)
	if err != nil {
		log().Warn("channel search chat lookup failed", "chatID", chat.ID, "err", err)

		return ChannelSearchResult{}, false
	}
	if full == nil {
		return ChannelSearchResult{}, false
	}

	return channelSearchResultFromChat(
		full,
		len(full.Members),
		viewerID != "" && slices.Contains(full.Members, viewerID),
	), true
}

func (s *Service) channelSearchByHandle(
	ctx context.Context,
	viewerID, name, domain string,
) (ChannelSearchResult, bool) {

	if domain == "" {
		return s.localChannelSearchResult(ctx, viewerID, name)
	}

	fullHandle := name + "@" + domain
	if result, ok := s.localChannelSearchResult(ctx, viewerID, fullHandle); ok {
		return result, true
	}
	card, ok := s.fetchRemoteChannelCard(ctx, domain, name)
	if !ok {
		return ChannelSearchResult{}, false
	}

	return federatedCardToSearchResult(&card, domain)
}

func (s *Service) fetchRemoteChannelCard(
	ctx context.Context,
	domain, name string,
) (FederatedChannelCard, bool) {

	if s.fed == nil {
		return FederatedChannelCard{}, false
	}
	reqCtx, cancel := context.WithTimeout(ctx, channelSearchPeerTimeout)
	defer cancel()

	urlStr := s.fed.URL(domain, federation.Path("channels", "by-handle", name))
	data, err := s.fed.Request(reqCtx, http.MethodGet, urlStr, nil)
	if err != nil {
		log().Debug("channel handle search failed", "domain", domain, "handle", name, "err", err)
		return FederatedChannelCard{}, false
	}
	var out struct {
		Channel FederatedChannelCard `json:"channel"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return FederatedChannelCard{}, false
	}

	return out.Channel, true
}

func federatedCardToSearchResult(card *FederatedChannelCard, domain string) (ChannelSearchResult, bool) {
	if card.ChatID == "" || card.Name == "" || !validHandle(card.Username) {
		return ChannelSearchResult{}, false
	}
	if card.EncryptionMode != ChannelModeServer {
		return ChannelSearchResult{}, false
	}
	if !UserIDBelongsToServer(card.OwnerID, domain) {
		return ChannelSearchResult{}, false
	}

	name := sanitizeFederatedDisplayText(card.Name)
	description := sanitizeFederatedDisplayText(card.Description)
	if name == "" || utf8.RuneCountInString(name) > groupNameMaxLen ||
		utf8.RuneCountInString(description) > channelDescriptionMaxLen {

		return ChannelSearchResult{}, false
	}

	return ChannelSearchResult{
		ChatID:         card.ChatID,
		Name:           name,
		Description:    description,
		Username:       card.Username + "@" + domain,
		Domain:         domain,
		EncryptionMode: card.EncryptionMode,
		MemberCount:    card.MemberCount,
		Federated:      true,
		Subscribed:     false,
	}, true
}

func (s *Service) channelSearchPeers(ctx context.Context) []string {
	peers := make([]string, 0)
	seen := make(map[string]struct{})
	ownDomain := ""
	if s.cfg != nil {
		ownDomain = s.cfg.Server.Domain
	}
	add := func(domain string) {
		domain = strings.TrimSpace(domain)
		if domain == "" || domain == ownDomain || len(peers) >= maxChannelSearchPeers {
			return
		}
		if _, exists := seen[domain]; exists {
			return
		}
		seen[domain] = struct{}{}
		peers = append(peers, domain)
	}

	if servers, err := s.repos.Federation.GetFederatedServers(ctx); err == nil {
		for _, server := range servers {
			add(server)
		}
	} else {
		log().Warn("channel search peers could not be listed", "err", err)
	}
	if keys, err := s.repos.Federation.ListPeerKeys(ctx); err == nil {
		for _, key := range keys {
			add(key.Domain)
		}
	} else {
		log().Warn("channel search peer keys could not be listed", "err", err)
	}

	return peers
}

func (s *Service) searchPeerChannels(ctx context.Context, query string) []ChannelSearchResult {
	if s.fed == nil {
		return []ChannelSearchResult{}
	}
	now := time.Now()
	s.channelSearchMu.Lock()
	if cached, ok := s.channelSearchCache[query]; ok && now.Before(cached.expiresAt) {
		out := append([]ChannelSearchResult(nil), cached.results...)
		s.channelSearchMu.Unlock()
		return out
	}
	s.channelSearchMu.Unlock()

	peers := s.channelSearchPeers(ctx)
	if len(peers) == 0 {
		return []ChannelSearchResult{}
	}

	reqCtx, cancel := context.WithTimeout(ctx, channelSearchPeerTimeout)
	defer cancel()

	batches := make(chan []ChannelSearchResult, len(peers))
	var wg sync.WaitGroup
	for _, peer := range peers {
		wg.Add(1)
		go func(domain string) {
			defer wg.Done()
			batches <- s.searchPeerChannelBatch(reqCtx, domain, query)
		}(peer)
	}
	wg.Wait()
	close(batches)

	results := make([]ChannelSearchResult, 0)
	for batch := range batches {
		results = append(results, batch...)
	}
	s.channelSearchMu.Lock()
	if s.channelSearchCache == nil || len(s.channelSearchCache) > 256 {
		s.channelSearchCache = make(map[string]channelSearchCacheEntry)
	}
	s.channelSearchCache[query] = channelSearchCacheEntry{
		results:   append([]ChannelSearchResult(nil), results...),
		expiresAt: time.Now().Add(channelSearchCacheTTL),
	}
	s.channelSearchMu.Unlock()
	return results
}

func (s *Service) searchPeerChannelBatch(
	ctx context.Context,
	domain, query string,
) []ChannelSearchResult {

	urlStr := s.fed.URL(domain, federation.Path("channels", "search")+"?q="+url.QueryEscape(query))
	data, err := s.fed.Request(ctx, http.MethodGet, urlStr, nil)
	if err != nil {
		if ctx.Err() == nil {
			log().Debug("channel search peer failed", "domain", domain, "err", err)
		}
		return nil
	}

	var out struct {
		Channels []FederatedChannelCard `json:"channels"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		log().Debug("channel search peer returned invalid JSON", "domain", domain, "err", err)
		return nil
	}

	results := make([]ChannelSearchResult, 0, min(len(out.Channels), maxChannelSearchPeerResults))
	for i := range out.Channels {
		if len(results) >= maxChannelSearchPeerResults {
			break
		}
		if result, ok := federatedCardToSearchResult(&out.Channels[i], domain); ok {
			results = append(results, result)
		}
	}

	return results
}

// SearchFederatedChannels returns the public channels owned by this server
// matching query, for a trusted peer's discovery search. Replicas of other
// servers' channels are excluded: a peer searches the owner directly.
func (s *Service) SearchFederatedChannels(ctx context.Context, query string) []FederatedChannelCard {
	if utf8.RuneCountInString(strings.TrimSpace(query)) < MinSearchRunes {
		return []FederatedChannelCard{}
	}

	out := make([]FederatedChannelCard, 0)
	for _, hit := range s.repos.Chats.SearchChannels(ctx, query, "") {
		chat := hit.Chat
		if chat.RemoteServer != "" || chat.EncryptionMode != ChannelModeServer || !validHandle(chat.Username) {
			continue
		}
		card := s.channelCard(chat)
		card.MemberCount = hit.MemberCount
		out = append(out, card)
		if len(out) >= maxFederatedChannelSearchResults {
			break
		}
	}

	return out
}

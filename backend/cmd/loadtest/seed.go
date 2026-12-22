package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	chatTypeGroup          = "group"
	defaultSeedUsers       = 50
	defaultSeedChats       = 8
	defaultSeedMessages    = 100
	defaultSeedWorkers     = 8
	defaultMessageBytes    = 200
	fixtureSchemaVersion   = 1
	maxSeedMessagesPerChat = 100_000
	maxSeedPrefixLen       = 20
	usernameMinLen         = 3
	usernameMaxLen         = 32
)

var (
	seedPrefixRE = regexp.MustCompile(`^[a-z0-9][a-z0-9_]{0,19}$`)
	usernameRE   = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9_]{0,30}[a-z0-9])?$`)
)

func normalizeSeedPrefix(raw string) (string, error) {
	prefix := strings.ToLower(strings.TrimSpace(raw))
	if prefix == "" || len(prefix) > maxSeedPrefixLen {
		return "", fmt.Errorf("%w: prefix must be 1-%d characters", errSeedOptions, maxSeedPrefixLen)
	}
	if !seedPrefixRE.MatchString(prefix) || strings.Contains(prefix, "__") || strings.HasSuffix(prefix, "_") {
		return "", fmt.Errorf(
			"%w: prefix must start with a letter/digit, contain only lowercase letters, digits and single underscores, and not end with an underscore",
			errSeedOptions,
		)
	}
	return prefix, nil
}

func fixtureUsername(prefix string, index int) string {
	return fmt.Sprintf("%s_u%03d", prefix, index+1)
}

func validLoadtestUsername(value string) bool {
	if len(value) < usernameMinLen || len(value) > usernameMaxLen {
		return false
	}
	if strings.Contains(value, "__") || strings.HasSuffix(value, "_") || strings.HasSuffix(value, "_bot") {
		return false
	}
	return usernameRE.MatchString(value)
}

type fixtureUser struct {
	Index       int      `json:"index"`
	Email       string   `json:"email"`
	Username    string   `json:"username"`
	DisplayName string   `json:"displayName"`
	UserID      string   `json:"userId"`
	Token       string   `json:"token"`
	ChatIDs     []string `json:"chatIDs"`
}

type fixtureChat struct {
	ID            string   `json:"id"`
	Type          string   `json:"type"`
	Name          string   `json:"name"`
	MemberIndices []int    `json:"memberIndices"`
	MessageIDs    []string `json:"messageIDs"`
}

type fixtureFile struct {
	Version   int           `json:"version"`
	BaseURL   string        `json:"baseUrl"`
	Prefix    string        `json:"prefix"`
	SeededAt  time.Time     `json:"seededAt"`
	Users     []fixtureUser `json:"users"`
	Chats     []fixtureChat `json:"chats"`
	HotChatID string        `json:"hotChatId"`
}

type seedOptions struct {
	BaseURL         string
	Prefix          string
	OutPath         string
	Users           int
	Chats           int
	MessagesPerChat int
	MessageBytes    int
	Concurrency     int
}

func loadFixtures(path string) (*fixtureFile, error) {
	//nolint:gosec // path is an explicit CLI argument.
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read fixtures %q: %w", path, err)
	}
	var fixtures fixtureFile
	if err := json.Unmarshal(data, &fixtures); err != nil {
		return nil, fmt.Errorf("decode fixtures: %w", err)
	}
	if err := validateFixtures(&fixtures); err != nil {
		return nil, err
	}
	return &fixtures, nil
}

func validateFixtures(fixtures *fixtureFile) error {
	if fixtures.Version != fixtureSchemaVersion {
		return fmt.Errorf("%w: unsupported fixtures version %d", errInvalidFixtures, fixtures.Version)
	}
	if len(fixtures.Users) == 0 {
		return fmt.Errorf("%w: fixtures contain no users", errInvalidFixtures)
	}
	if fixtures.HotChatID == "" {
		return fmt.Errorf("%w: fixtures contain no hotChatId", errInvalidFixtures)
	}
	chatIDs := make(map[string]struct{}, len(fixtures.Chats))
	for idx := range fixtures.Chats {
		chat := &fixtures.Chats[idx]
		if chat.ID == "" {
			return fmt.Errorf("%w: fixture chat %d has no id", errInvalidFixtures, idx)
		}
		if _, exists := chatIDs[chat.ID]; exists {
			return fmt.Errorf("%w: duplicate fixture chat id %q", errInvalidFixtures, chat.ID)
		}
		chatIDs[chat.ID] = struct{}{}
		for _, memberIdx := range chat.MemberIndices {
			if memberIdx < 0 || memberIdx >= len(fixtures.Users) {
				return fmt.Errorf("%w: chat %q has out-of-range member %d", errInvalidFixtures, chat.ID, memberIdx)
			}
		}
	}
	hotChat, ok := fixtureChatByID(fixtures, fixtures.HotChatID)
	if !ok {
		return fmt.Errorf("%w: hotChatId %q is not present in chats", errInvalidFixtures, fixtures.HotChatID)
	}
	hotMembers := make(map[int]struct{}, len(hotChat.MemberIndices))
	for _, memberIdx := range hotChat.MemberIndices {
		hotMembers[memberIdx] = struct{}{}
	}
	userIDs := make(map[string]struct{}, len(fixtures.Users))
	for idx := range fixtures.Users {
		user := &fixtures.Users[idx]
		if user.Token == "" || user.UserID == "" {
			return fmt.Errorf("%w: fixture user %d has no token or id", errInvalidFixtures, idx)
		}
		if _, exists := userIDs[user.UserID]; exists {
			return fmt.Errorf("%w: duplicate fixture userId %q", errInvalidFixtures, user.UserID)
		}
		userIDs[user.UserID] = struct{}{}
		if len(user.ChatIDs) == 0 {
			return fmt.Errorf("%w: fixture user %d has no chats", errInvalidFixtures, idx)
		}
		for _, chatID := range user.ChatIDs {
			if _, exists := chatIDs[chatID]; !exists {
				return fmt.Errorf("%w: fixture user %d references unknown chat %q", errInvalidFixtures, idx, chatID)
			}
		}
		if !slices.Contains(user.ChatIDs, fixtures.HotChatID) {
			return fmt.Errorf("%w: fixture user %d is not a member of the hot chat", errInvalidFixtures, idx)
		}
		if _, isMember := hotMembers[idx]; !isMember {
			return fmt.Errorf("%w: fixture user %d is missing from hot chat members", errInvalidFixtures, idx)
		}
	}
	return nil
}

func fixtureChatByID(fixtures *fixtureFile, chatID string) (*fixtureChat, bool) {
	for idx := range fixtures.Chats {
		if fixtures.Chats[idx].ID == chatID {
			return &fixtures.Chats[idx], true
		}
	}
	return nil, false
}

func saveFixtures(path string, fixtures *fixtureFile) error {
	if dir := filepath.Dir(path); dir != "." {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return fmt.Errorf("create fixtures directory: %w", err)
		}
	}
	data, err := json.MarshalIndent(fixtures, "", "  ")
	if err != nil {
		return fmt.Errorf("encode fixtures: %w", err)
	}
	tmpPath := path + ".tmp"
	if err := os.WriteFile(tmpPath, append(data, '\n'), 0o600); err != nil {
		return fmt.Errorf("write fixtures: %w", err)
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return fmt.Errorf("replace fixtures: %w", err)
	}
	return nil
}

func validateSeedOptions(opts *seedOptions) error {
	if opts.BaseURL == "" {
		return fmt.Errorf("%w: base URL is required", errSeedOptions)
	}
	prefix, err := normalizeSeedPrefix(opts.Prefix)
	if err != nil {
		return err
	}
	opts.Prefix = prefix
	if opts.OutPath == "" {
		return fmt.Errorf("%w: output path is required", errSeedOptions)
	}
	if opts.Users < 2 {
		return fmt.Errorf("%w: at least 2 users are required", errSeedOptions)
	}
	if opts.Users > 1000 {
		return fmt.Errorf("%w: at most 1000 users are supported", errSeedOptions)
	}
	if opts.Chats < 1 || opts.Chats*2 > opts.Users {
		return fmt.Errorf("%w: chats must be at least 1 and at most users/2", errSeedOptions)
	}
	if opts.MessagesPerChat < 0 || opts.MessagesPerChat > maxSeedMessagesPerChat {
		return fmt.Errorf("%w: messages-per-chat must be between 0 and %d", errSeedOptions, maxSeedMessagesPerChat)
	}
	if opts.MessageBytes < 1 || opts.MessageBytes > 8000 {
		return fmt.Errorf("%w: message-bytes must be between 1 and 8000", errSeedOptions)
	}
	if opts.Concurrency < 1 || opts.Concurrency > 64 {
		return fmt.Errorf("%w: concurrency must be between 1 and 64", errSeedOptions)
	}
	if !validLoadtestUsername(fixtureUsername(prefix, opts.Users-1)) {
		return fmt.Errorf("%w: generated username is invalid", errSeedOptions)
	}
	return nil
}

func runSeed(ctx context.Context, opts *seedOptions) (*fixtureFile, error) {
	if err := validateSeedOptions(opts); err != nil {
		return nil, err
	}
	client := newAPIClient(opts.BaseURL, 30*time.Second)
	fixtures := &fixtureFile{
		Version:  fixtureSchemaVersion,
		BaseURL:  strings.TrimRight(opts.BaseURL, "/"),
		Prefix:   opts.Prefix,
		SeededAt: time.Now().UTC(),
		Users:    make([]fixtureUser, opts.Users),
	}
	err := forEachParallel(ctx, opts.Users, opts.Concurrency, func(index int) error {
		email := fmt.Sprintf("%s_u%03d@example.com", opts.Prefix, index+1)
		username := fixtureUsername(opts.Prefix, index)
		token, userID, loginErr := client.login(
			ctx, email, username, username, fmt.Sprintf("%s-dev-%03d", opts.Prefix, index+1),
			syntheticIP(index),
		)
		if loginErr != nil {
			return fmt.Errorf("seed user %d: %w", index, loginErr)
		}
		fixtures.Users[index] = fixtureUser{
			Index:       index,
			Email:       email,
			Username:    username,
			DisplayName: username,
			UserID:      userID,
			Token:       token,
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	hotChatID, err := createHotChat(ctx, client, fixtures, opts)
	if err != nil {
		return nil, err
	}
	fixtures.HotChatID = hotChatID
	if err := createFixtureChats(ctx, client, fixtures, opts); err != nil {
		return nil, err
	}
	if err := seedChatMessages(ctx, client, fixtures, opts); err != nil {
		return nil, err
	}
	if err := saveFixtures(opts.OutPath, fixtures); err != nil {
		return nil, err
	}
	return fixtures, nil
}

func createHotChat(
	ctx context.Context,
	client *apiClient,
	fixtures *fixtureFile,
	opts *seedOptions,
) (string, error) {

	memberIDs := make([]string, 0, len(fixtures.Users)-1)
	for idx := 1; idx < len(fixtures.Users); idx++ {
		memberIDs = append(memberIDs, fixtures.Users[idx].UserID)
	}
	chatID, err := client.createChat(ctx, fixtures.Users[0].Token, syntheticIP(900), createChatRequest{
		Type:      chatTypeGroup,
		Name:      opts.Prefix + " hot",
		MemberIDs: memberIDs,
	})
	if err != nil {
		return "", fmt.Errorf("create hot chat: %w", err)
	}
	for idx := range fixtures.Users {
		fixtures.Users[idx].ChatIDs = append(fixtures.Users[idx].ChatIDs, chatID)
	}
	fixtures.Chats = append(fixtures.Chats, fixtureChat{
		ID:            chatID,
		Type:          chatTypeGroup,
		Name:          opts.Prefix + " hot",
		MemberIndices: allIndices(len(fixtures.Users)),
	})
	return chatID, nil
}

func allIndices(count int) []int {
	indices := make([]int, count)
	for idx := range indices {
		indices[idx] = idx
	}
	return indices
}

func createFixtureChats(
	ctx context.Context,
	client *apiClient,
	fixtures *fixtureFile,
	opts *seedOptions,
) error {

	for chatIdx := range opts.Chats {
		members := make([]int, 0, opts.Users/opts.Chats+1)
		for userIdx := range len(fixtures.Users) {
			if userIdx%opts.Chats == chatIdx {
				members = append(members, userIdx)
			}
		}
		memberIDs := make([]string, 0, len(members)-1)
		for _, memberIdx := range members[1:] {
			memberIDs = append(memberIDs, fixtures.Users[memberIdx].UserID)
		}
		name := fmt.Sprintf("%s-chat-%02d", opts.Prefix, chatIdx+1)
		chatID, err := client.createChat(
			ctx, fixtures.Users[members[0]].Token, syntheticIP(800+chatIdx),
			createChatRequest{Type: chatTypeGroup, Name: name, MemberIDs: memberIDs},
		)
		if err != nil {
			return fmt.Errorf("create chat %d: %w", chatIdx, err)
		}
		for _, memberIdx := range members {
			fixtures.Users[memberIdx].ChatIDs = append(fixtures.Users[memberIdx].ChatIDs, chatID)
		}
		fixtures.Chats = append(fixtures.Chats, fixtureChat{
			ID:            chatID,
			Type:          chatTypeGroup,
			Name:          name,
			MemberIndices: members,
		})
	}
	return nil
}

func seedChatMessages(
	ctx context.Context,
	client *apiClient,
	fixtures *fixtureFile,
	opts *seedOptions,
) error {

	if opts.MessagesPerChat == 0 {
		return nil
	}
	count := len(fixtures.Chats) - 1
	return forEachParallel(ctx, count, opts.Concurrency, func(chatIdx int) error {
		// fixtures.Chats[0] is the hot SSE chat; seeded history belongs to the
		// regular chats that follow it.
		chat := &fixtures.Chats[chatIdx+1]
		messageIDs := make([]string, 0, opts.MessagesPerChat)
		for msgIdx := range opts.MessagesPerChat {
			senderIdx := chat.MemberIndices[msgIdx%len(chat.MemberIndices)]
			sender := fixtures.Users[senderIdx]
			text := buildMessageText(opts.Prefix, chatIdx, msgIdx, opts.MessageBytes)
			messageID, _, err := client.sendMessage(ctx, sender.Token, syntheticIP(700+chatIdx), chat.ID, "", text)
			if err != nil {
				return fmt.Errorf("seed message %d in chat %d: %w", msgIdx, chatIdx, err)
			}
			messageIDs = append(messageIDs, messageID)
		}
		chat.MessageIDs = messageIDs
		return nil
	})
}

func buildMessageText(prefix string, chatIdx, msgIdx, bytes int) string {
	header := fmt.Sprintf("%s seed c%d m%d ", prefix, chatIdx, msgIdx)
	if len(header) >= bytes {
		return header[:bytes]
	}
	return header + strings.Repeat("x", bytes-len(header))
}

func forEachParallel(parent context.Context, total, concurrency int, task func(index int) error) error {
	if total <= 0 {
		return nil
	}
	if concurrency > total {
		concurrency = total
	}
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	tasks := make(chan int)
	var waitGroup sync.WaitGroup
	var errOnce sync.Once
	var firstErr error
	for range concurrency {
		waitGroup.Go(func() {
			for index := range tasks {
				if err := task(index); err != nil {
					errOnce.Do(func() {
						firstErr = err
						cancel()
					})
					return
				}
			}
		})
	}
	go func() {
		defer close(tasks)
		for index := range total {
			select {
			case tasks <- index:
			case <-ctx.Done():
				return
			}
		}
	}()
	waitGroup.Wait()
	return firstErr
}

func printSeedSummary(fixtures *fixtureFile, outPath string) {
	totalMessages := 0
	for idx := range fixtures.Chats {
		totalMessages += len(fixtures.Chats[idx].MessageIDs)
	}
	printOutf(
		"seeded %d users, %d chats (%d messages) at %s; fixtures: %s\n",
		len(fixtures.Users), len(fixtures.Chats), totalMessages, fixtures.BaseURL, outPath,
	)
}

func runIDFromTime() string {
	return strconv.FormatInt(time.Now().UnixNano(), 36)
}

func printOutf(format string, args ...any) {
	//nolint:errcheck // best-effort CLI output.
	fmt.Fprintf(os.Stdout, format, args...)
}

func printErrf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, format, args...)
}

package service

import (
	"context"
	"fmt"
	"time"

	"fast_chat/model"
	"fast_chat/store"
)

const syncDefaultSince = "1970-01-01T00:00:00Z"

// syncCursorSafetyLag keeps the delta cursor behind the wall clock. Row
// timestamps are taken before the write transaction acquires the SQLite write
// lock, so a reader can observe a cursor past a row that commits moments
// later; overlapping the tail by a few seconds (applications are idempotent)
// closes that window for local sync and federation catch-up alike.
const syncCursorSafetyLag = 5 * time.Second

// SyncChatDTO describes a changed chat in the sync response.
type SyncChatDTO struct {
	ID                string             `json:"id"`
	Type              string             `json:"type"`
	Name              string             `json:"name"`
	OwnerID           string             `json:"ownerId"`
	AvatarURL         string             `json:"avatarUrl,omitempty"`
	PinnedMessageIDs  []string           `json:"pinnedMessageIds,omitempty"` //nolint:tagliatelle // the API uses lower-case Id
	Members           []MemberView       `json:"members"`
	BotID             string             `json:"botId,omitempty"`
	IsBotChat         bool               `json:"isBotChat,omitempty"`
	BotEncryptionMode string             `json:"botEncryptionMode,omitempty"`
	Description       string             `json:"description,omitempty"`
	EncryptionMode    string             `json:"encryptionMode,omitempty"`
	MyRole            string             `json:"myRole,omitempty"`
	CreatedAt         time.Time          `json:"createdAt"`
	LastMessage       *model.LastMessage `json:"lastMessage,omitempty"`
	UnreadCount       int                `json:"unreadCount"`
	MentionCount      int                `json:"mentionCount,omitempty"`
	PinnedAt          *time.Time         `json:"pinnedAt,omitempty"`
	ActiveGroupCall   *GroupCallView     `json:"activeGroupCall,omitempty"`
	HostedRemotely    bool               `json:"hostedRemotely,omitempty"`
	Username          string             `json:"username,omitempty"`
}

// SyncDeletedMessageDTO is a tombstone for a deleted message.
type SyncDeletedMessageDTO struct {
	ChatID    string    `json:"chatId"`
	MessageID string    `json:"messageId"`
	DeletedAt time.Time `json:"deletedAt"`
}

// SyncDeletedChatDTO is a tombstone for a deleted chat.
type SyncDeletedChatDTO struct {
	ChatID    string    `json:"chatId"`
	DeletedAt time.Time `json:"deletedAt"`
}

// SyncReactionDTO is the authoritative reaction aggregate of one message in
// the sync delta. Reactions is the recomputed aggregate (REPLACE, not a
// patch): a message whose reactions were all removed arrives with an empty
// list, so no tombstones are needed. Me is resolved for the requesting user.
// Catch-up horizon: removals older than the tombstone GC window leave no
// trace, so a client offline longer than that window must refetch instead of
// relying on the delta to clear them.
type SyncReactionDTO struct {
	MessageID string                  `json:"messageId"`
	ChatID    string                  `json:"chatId"`
	Reactions []model.ReactionSummary `json:"reactions"`
	UpdatedAt time.Time               `json:"updatedAt"`
}

// SyncReadDTO is one read/delivery receipt changed since the cursor.
type SyncReadDTO struct {
	MessageID string    `json:"messageId"`
	ChatID    string    `json:"chatId"`
	UserID    string    `json:"userId"`
	Status    string    `json:"status"`
	ReadAt    time.Time `json:"readAt"`
}

// SyncResponse is the state of the account as the server sees it.
//
// The chat list is complete, not a delta: a chat the user joined, a renamed
// group or a changed membership does not change the creation date of the
// chat, so a "changed since" query would lose exactly the changes that
// matter while the client was offline. The messages and the tombstones are
// deltas since the cursor of the client.
//
// The messages of the threads travel in their own list: the client keeps them
// in a separate store, and a single list would put every thread message back
// into the chat feed.
//
// ReactionUpdates and ReadUpdates are the offline catch-up for the live SSE
// events: the reaction aggregates (authoritative REPLACE state) and the
// read/delivery receipts changed since the cursor, scoped to the requesting
// user's chats.
type SyncResponse struct {
	ServerNow       time.Time               `json:"serverNow"`
	Chats           []SyncChatDTO           `json:"chats"`
	DeletedChats    []SyncDeletedChatDTO    `json:"deletedChats"`
	Messages        []model.Message         `json:"messages"`
	ThreadMessages  []model.Message         `json:"threadMessages"`
	DeletedMessages []SyncDeletedMessageDTO `json:"deletedMessages"`
	ReactionUpdates []SyncReactionDTO       `json:"reactionUpdates,omitempty"`
	ReadUpdates     []SyncReadDTO           `json:"readUpdates,omitempty"`
	OnlineStatus    map[string]bool         `json:"onlineStatus,omitempty"`
	ContactAliases  []model.ContactAlias    `json:"contactAliases"`
	// NextSince continues the delta when a list hit the page limit
	// (RFC3339, empty when the delta is complete); NextSinceID is its id
	// tiebreaker. The client loops on them; the (time, id) keyset never
	// loses or duplicates rows.
	NextSince   string `json:"nextSince,omitempty"`
	NextSinceID string `json:"nextSinceId,omitempty"`
}

// Sync returns one page of the account state: the full list of its chats
// and the messages, tombstones, reaction aggregates and read receipts that
// changed since the given timestamp, bounded by limit per list. NextSince
// carries the cursor for the next page (empty when no list is full); the
// client loops on it until it is empty. The cursor is the minimum across
// lists, so resuming re-delivers only already-seen tails, which upsert
// idempotently downstream (upsert by id): rows are never lost or duplicated.
//
// Storage failures are returned, never an empty page: emptiness means "end
// of history" to the client, which could then wrongly discard its cache.
func (s *Service) Sync(ctx context.Context, userID string, since time.Time, sinceID string, limit int) (SyncResponse, error) {
	if _, err := s.repos.Chats.EnsureSelfChat(ctx, userID); err != nil {
		log().Error("failed to ensure self-chat", "err", err)
	}

	// The cursor must be older than every row the response could miss. Taking
	// it before the queries keeps rows committed during the request visible
	// to the next delta, and the safety lag covers a writer that stamped its
	// row before waiting on the write lock. Overlap is harmless: the client
	// applies rows idempotently.
	serverNow := time.Now().UTC().Add(-syncCursorSafetyLag)

	// Tombstones are read before the chat list: if a chat is hidden between
	// the two queries, this delta must not contain the chat at all. The other
	// order would return the chat together with its tombstone, and the client
	// would recreate an empty chat whose history is no longer synced.
	deletedChats, deletedChatsPage, err := s.buildDeletedChats(ctx, userID, since, sinceID, limit)
	if err != nil {
		return SyncResponse{}, err
	}

	chats, err := s.repos.Users.GetUserChatsE(ctx, userID)
	if err != nil {
		return SyncResponse{}, err
	}

	// The reverse interleaving is possible too: the chat was unhidden (a new
	// message, a reopened dialog) after the tombstone was read, so the same
	// response could carry both. The client drops the chat on the tombstone
	// and loses the history it already had, so a chat that is visible now
	// wins over a tombstone of the same chat: the tombstone is already
	// cleared in the database.
	deletedChats = dropVisibleChatTombstones(deletedChats, chats)

	chatIDs, memberIDs := collectChatAndMemberIDs(chats)

	// A block has to silence presence in the periodic refresh too. The set
	// is loaded once for the whole response; the online map is masked before
	// the views are built, and the last-seen instant is cleared afterwards.
	blocked := s.blockedPeerSet(ctx, userID)

	onlineStatus := make(map[string]bool, len(memberIDs))
	for _, id := range memberIDs {
		if _, ok := blocked[id]; ok {
			onlineStatus[id] = false

			continue
		}
		onlineStatus[id] = s.repos.Presence.IsOnline(id)
	}

	msgPage, err := s.repos.Messages.MessagesChangedSince(ctx, chatIDs, since, sinceID, limit)
	if err != nil {
		return SyncResponse{}, err
	}
	messages := msgPage.Rows
	if messages == nil {
		messages = []model.Message{}
	}

	threadPage, err := s.repos.Threads.ThreadMessagesChangedSince(ctx, chatIDs, since, sinceID, limit)
	if err != nil {
		return SyncResponse{}, err
	}
	threadMessages := threadPage.Rows
	if threadMessages == nil {
		threadMessages = []model.Message{}
	}

	chatsByID := make(map[string]*model.Chat, len(chats))
	for _, chat := range chats {
		chatsByID[chat.ID] = chat
	}
	for i := range messages {
		if chat, ok := chatsByID[messages[i].ChatID]; ok {
			messages[i] = *maskChannelMessageForViewer(chat, userID, &messages[i])
		}
	}
	for i := range threadMessages {
		if chat, ok := chatsByID[threadMessages[i].ChatID]; ok {
			threadMessages[i] = *maskChannelMessageForViewer(chat, userID, &threadMessages[i])
		}
	}

	s.attachReactions(ctx, messages, userID)
	s.attachReactions(ctx, threadMessages, userID)
	s.attachGroupCallViews(ctx, messages)

	deletedMessages, deletedPage, err := s.buildDeletedMessages(ctx, chatIDs, since, sinceID, limit)
	if err != nil {
		return SyncResponse{}, err
	}

	// Reactions and read states travel only over SSE while online; the two
	// lists below replay what an offline client missed, paged and merged
	// exactly like the message lists.
	reactionUpdates, reactionPage, err := s.buildReactionUpdates(ctx, chatIDs, userID, since, sinceID, limit)
	if err != nil {
		return SyncResponse{}, err
	}

	readUpdates, readPage, err := s.buildReadUpdates(ctx, chatIDs, since, sinceID, limit)
	if err != nil {
		return SyncResponse{}, err
	}

	nextSince, nextSinceID := nextSyncCursor(
		cursorPage{msgPage.NextSince, msgPage.NextID, msgPage.HasMore},
		cursorPage{threadPage.NextSince, threadPage.NextID, threadPage.HasMore},
		cursorPage{deletedPage.NextSince, deletedPage.NextID, deletedPage.HasMore},
		cursorPage{deletedChatsPage.NextSince, deletedChatsPage.NextID, deletedChatsPage.HasMore},
		cursorPage{reactionPage.NextSince, reactionPage.NextID, reactionPage.HasMore},
		cursorPage{readPage.NextSince, readPage.NextID, readPage.HasMore},
	)

	chatViews, err := s.buildChats(ctx, chats, userID, onlineStatus)
	if err != nil {
		return SyncResponse{}, err
	}
	maskBlockedSyncPresence(chatViews, blocked)
	aliases, err := s.repos.Aliases.ListContactAliases(ctx, userID)
	if err != nil {
		return SyncResponse{}, err
	}

	return SyncResponse{
		ServerNow:       serverNow,
		Chats:           chatViews,
		Messages:        messages,
		ThreadMessages:  threadMessages,
		DeletedMessages: deletedMessages,
		DeletedChats:    deletedChats,
		ReactionUpdates: reactionUpdates,
		ReadUpdates:     readUpdates,
		OnlineStatus:    onlineStatus,
		ContactAliases:  aliases,
		NextSince:       nextSince,
		NextSinceID:     nextSinceID,
	}, nil
}

// dropVisibleChatTombstones removes tombstones of chats the user can see right
// now: the two lists are read at different instants, and a chat unhidden in
// between must not be deleted on the client by the stale tombstone.
func dropVisibleChatTombstones(tombs []SyncDeletedChatDTO, chats []*model.Chat) []SyncDeletedChatDTO {
	if len(tombs) == 0 || len(chats) == 0 {
		return tombs
	}

	visible := make(map[string]struct{}, len(chats))
	for _, chat := range chats {
		visible[chat.ID] = struct{}{}
	}

	out := make([]SyncDeletedChatDTO, 0, len(tombs))
	for _, tomb := range tombs {
		if _, ok := visible[tomb.ChatID]; ok {
			continue
		}
		out = append(out, tomb)
	}

	return out
}

// cursorPage is one paged list's contribution to the combined next cursor.
type cursorPage struct {
	cursor   time.Time
	cursorID string
	hasMore  bool
}

// nextSyncCursor is the minimum keyset cursor over the full lists: the
// resume position (time, id) of the list that ran out first. Empty when
// every list fit in one page: the client stops paging. Resuming from the
// minimum redelivers the tail of the shorter lists, which is harmless
// because every application is idempotent; the (time, id) keyset itself
// never repeats or skips a row.
func nextSyncCursor(pages ...cursorPage) (string, string) {
	var best *cursorPage
	for i := range pages {
		page := &pages[i]
		if !page.hasMore {
			continue
		}
		if best == nil || page.cursor.Before(best.cursor) ||
			(page.cursor.Equal(best.cursor) && page.cursorID < best.cursorID) {

			best = page
		}
	}
	if best == nil {
		return "", ""
	}
	// Full precision: a truncated second lets a keyset page repeat itself
	// forever when more than `limit` rows share the same second.
	return best.cursor.UTC().Format(time.RFC3339Nano), best.cursorID
}

// ParseSince parses an RFC3339 since timestamp from a query parameter, falling
// back to the epoch when blank.
func ParseSince(sinceStr string) (time.Time, error) {
	if sinceStr == "" {
		sinceStr = syncDefaultSince
	}

	return time.Parse(time.RFC3339, sinceStr)
}

// buildChats returns the full list of the user's chats.
//
// The list is deliberately not a delta. A "changed since" query cannot see
// the changes that matter most offline: a group the user joined, a group that
// was renamed, a member that was added or removed — none of them change the
// creation date of the chat. The list holds only the chats the user belongs
// to, so sending it whole is cheap and leaves no gap.
func (s *Service) buildChats(
	ctx context.Context,
	chats []*model.Chat,
	viewerID string,
	onlineStatus map[string]bool,
) ([]SyncChatDTO, error) {

	if len(chats) == 0 {
		return []SyncChatDTO{}, nil
	}

	out := make([]SyncChatDTO, 0, len(chats))

	memberIDs := make(map[string]struct{})
	for _, chat := range chats {
		for _, memberID := range chat.Members {
			memberIDs[memberID] = struct{}{}
		}
	}
	ids := make([]string, 0, len(memberIDs))
	for id := range memberIDs {
		ids = append(ids, id)
	}
	users := s.repos.Users.GetUsersFullByIDs(ctx, ids)
	botIDs := make([]string, 0)
	fileIDs := make([]string, 0)
	chatIDs := make([]string, 0, len(chats))
	for _, chat := range chats {
		chatIDs = append(chatIDs, chat.ID)
		if chat.BotID != "" {
			botIDs = append(botIDs, chat.BotID)
		}
		if chat.AvatarFileID != "" {
			fileIDs = append(fileIDs, chat.AvatarFileID)
		}
	}
	bots := s.repos.Bots.GetBotsByUserIDs(ctx, botIDs)
	files := s.repos.Files.GetFilesByIDs(ctx, fileIDs)
	pins := s.repos.Pins.GetPinnedMessageIDsByChats(ctx, chatIDs)

	// A private row shows when the peer was last around. Groups keep the
	// member count, so only peers of direct chats need the trail.
	privateMemberIDs := make([]string, 0)
	for _, chat := range chats {
		if chat.Type == callChatTypePrivate {
			privateMemberIDs = append(privateMemberIDs, chat.Members...)
		}
	}
	lastSeen := s.repos.Presence.LastSeenByUserIDs(ctx, privateMemberIDs)

	state, err := s.loadChatListState(ctx, viewerID, chatIDs)
	if err != nil {
		return nil, err
	}

	for _, chat := range chats {
		view := s.enrichSyncChat(chat, users, bots, files, pins, lastSeen, onlineStatus, state, viewerID)
		if call, ok := state.activeCalls[chat.ID]; ok {
			live := s.groupCallViewWithLive(ctx, call)
			view.ActiveGroupCall = &live
		}
		out = append(out, SyncChatDTO(view))
	}

	return out, nil
}

func (s *Service) enrichSyncChat(
	chat *model.Chat,
	users map[string]*model.User,
	bots map[string]*model.Bot,
	files map[string]*model.File,
	pins map[string][]string,
	lastSeen map[string]time.Time,
	onlineStatus map[string]bool,
	state chatListState,
	viewerID string,
) ChatView {

	view := ChatView{
		ID: chat.ID, Type: chat.Type, Name: chat.Name, OwnerID: chat.OwnerID,
		BotID: chat.BotID, IsBotChat: chat.BotID != "", BotEncryptionMode: chat.BotEncryptionMode,
		Description:    chat.Description,
		EncryptionMode: chat.EncryptionMode,
		MyRole:         RoleOf(chat, viewerID),
		CreatedAt:      chat.CreatedAt,
		HostedRemotely: chat.RemoteServer != "",
		Username:       chat.Username,
	}
	if chat.AvatarFileID != "" {
		if f, ok := files[chat.AvatarFileID]; ok {
			view.AvatarURL = f.ToFileInfo().URL
		}
	}
	if bot, ok := bots[chat.BotID]; ok {
		view.BotEncryptionMode = bot.EncryptionMode
	}
	view.PinnedMessageIDs = pins[chat.ID]
	for _, memberID := range chat.Members {
		nick := ""
		online := onlineStatus[memberID]
		if onlineStatus == nil {
			online = s.repos.Presence.IsOnline(memberID)
		}
		memberView := MemberView{ID: memberID, Nick: nick, Online: online, Role: chat.Roles[memberID]}
		if user, ok := users[memberID]; ok {
			// nosemgrep: go.lang.correctness.eqeq-is-bad -- empty-string check, not a self-comparison
			if nick == "" {
				nick = user.DisplayName
				if nick == "" {
					nick = user.Username
				}
				memberView.Nick = nick
			}
			memberView.Username = user.Username
			memberView.DisplayName = user.DisplayName
			memberView.IsBot = user.IsBot
			if user.AvatarFileID != "" {
				memberView.AvatarURL = "/api/files/" + user.AvatarFileID
			}
		} else if nick == "" { // nosemgrep: go.lang.correctness.eqeq-is-bad -- empty-string check, not a self-comparison
			memberView.Nick = memberID
		}
		if chat.Type == callChatTypePrivate && !memberView.IsBot {
			if seen, ok := lastSeen[memberID]; ok && !seen.IsZero() {
				seen := seen
				memberView.LastSeenAt = &seen
			}
		}
		view.Members = append(view.Members, memberView)
	}

	applyChatListState(&view, chat.ID, state)
	view.LastMessage = maskChannelLastMessageForViewer(chat, viewerID, view.LastMessage)

	return view
}

func (s *Service) buildDeletedMessages(
	ctx context.Context,
	chatIDs []string,
	since time.Time,
	sinceID string,
	limit int,
) ([]SyncDeletedMessageDTO, store.DeltaPage[model.DeletedMessage], error) {

	page, err := s.repos.Messages.DeletedMessagesSince(ctx, chatIDs, since, sinceID, limit)
	if err != nil {
		return nil, store.DeltaPage[model.DeletedMessage]{}, err
	}
	tombs := page.Rows
	if len(tombs) == 0 {
		return []SyncDeletedMessageDTO{}, store.DeltaPage[model.DeletedMessage]{}, nil
	}

	out := make([]SyncDeletedMessageDTO, 0, len(tombs))

	for _, t := range tombs {
		out = append(out, SyncDeletedMessageDTO{
			ChatID:    t.ChatID,
			MessageID: t.MessageID,
			DeletedAt: t.DeletedAt,
		})
	}

	return out, page, nil
}

func (s *Service) buildDeletedChats(
	ctx context.Context,
	userID string,
	since time.Time,
	sinceID string,
	limit int,
) ([]SyncDeletedChatDTO, store.DeltaPage[model.DeletedChat], error) {

	page, err := s.repos.Chats.DeletedChatsSince(ctx, userID, since, sinceID, limit)
	if err != nil {
		return nil, store.DeltaPage[model.DeletedChat]{}, err
	}
	tombs := page.Rows
	if len(tombs) == 0 {
		return []SyncDeletedChatDTO{}, store.DeltaPage[model.DeletedChat]{}, nil
	}

	out := make([]SyncDeletedChatDTO, 0, len(tombs))

	for _, t := range tombs {
		out = append(out, SyncDeletedChatDTO{
			ChatID:    t.ChatID,
			DeletedAt: t.DeletedAt,
		})
	}

	return out, page, nil
}

// buildReactionUpdates returns the per-message reaction aggregates changed
// since the cursor, scoped to the requesting user's chats. The summaries are
// recomputed through the same aggregation the live messages use, so Me
// resolves for the requesting user and a fully-removed aggregate arrives
// empty (authoritative REPLACE, no tombstones).
func (s *Service) buildReactionUpdates(
	ctx context.Context,
	chatIDs []string,
	viewerID string,
	since time.Time,
	sinceID string,
	limit int,
) ([]SyncReactionDTO, store.DeltaPage[store.ReactionAggregateChange], error) {

	page, err := s.repos.Reactions.ReactionAggregatesChangedSince(ctx, chatIDs, since, sinceID, limit)
	if err != nil {
		return nil, store.DeltaPage[store.ReactionAggregateChange]{}, fmt.Errorf("reaction updates: %w", err)
	}
	if len(page.Rows) == 0 {
		return []SyncReactionDTO{}, store.DeltaPage[store.ReactionAggregateChange]{}, nil
	}

	ids := make([]string, len(page.Rows))
	for i, row := range page.Rows {
		ids[i] = row.MessageID
	}
	aggregates, err := s.repos.Reactions.GetReactionsForMessages(ctx, ids, viewerID)
	if err != nil {
		return nil, store.DeltaPage[store.ReactionAggregateChange]{}, fmt.Errorf("reaction updates: %w", err)
	}

	out := make([]SyncReactionDTO, 0, len(page.Rows))
	for _, row := range page.Rows {
		reactions := aggregates[row.MessageID]
		if reactions == nil {
			reactions = []model.ReactionSummary{}
		}
		out = append(out, SyncReactionDTO{
			MessageID: row.MessageID,
			ChatID:    row.ChatID,
			Reactions: reactions,
			UpdatedAt: row.UpdatedAt,
		})
	}

	return out, page, nil
}

// buildReadUpdates returns the read/delivery receipts of the requesting
// user's chats changed since the cursor.
func (s *Service) buildReadUpdates(
	ctx context.Context,
	chatIDs []string,
	since time.Time,
	sinceID string,
	limit int,
) ([]SyncReadDTO, store.DeltaPage[store.ReadStatusChange], error) {

	page, err := s.repos.Reads.ReadStatusesChangedSince(ctx, chatIDs, since, sinceID, limit)
	if err != nil {
		return nil, store.DeltaPage[store.ReadStatusChange]{}, fmt.Errorf("read updates: %w", err)
	}
	if len(page.Rows) == 0 {
		return []SyncReadDTO{}, store.DeltaPage[store.ReadStatusChange]{}, nil
	}

	out := make([]SyncReadDTO, 0, len(page.Rows))
	for _, row := range page.Rows {
		out = append(out, SyncReadDTO{
			MessageID: row.MessageID,
			ChatID:    row.ChatID,
			UserID:    row.UserID,
			Status:    row.Status,
			ReadAt:    row.ReadAt,
		})
	}

	return out, page, nil
}

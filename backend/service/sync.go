package service

import (
	"context"
	"time"

	"fast_chat/model"
	"fast_chat/store"
)

const syncDefaultSince = "1970-01-01T00:00:00Z"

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
	CreatedAt         time.Time          `json:"createdAt"`
	LastMessage       *model.LastMessage `json:"lastMessage,omitempty"`
	UnreadCount       int                `json:"unreadCount"`
	PinnedAt          *time.Time         `json:"pinnedAt,omitempty"`
	ActiveGroupCall   *GroupCallView     `json:"activeGroupCall,omitempty"`
	HostedRemotely    bool               `json:"hostedRemotely,omitempty"`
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
type SyncResponse struct {
	ServerNow       time.Time               `json:"serverNow"`
	Chats           []SyncChatDTO           `json:"chats"`
	DeletedChats    []SyncDeletedChatDTO    `json:"deletedChats"`
	Messages        []model.Message         `json:"messages"`
	ThreadMessages  []model.Message         `json:"threadMessages"`
	DeletedMessages []SyncDeletedMessageDTO `json:"deletedMessages"`
	OnlineStatus    map[string]bool         `json:"onlineStatus,omitempty"`
	// NextSince continues the delta when a list hit the page limit
	// (RFC3339, empty when the delta is complete); NextSinceID is its id
	// tiebreaker. The client loops on them; the (time, id) keyset never
	// loses or duplicates rows.
	NextSince   string `json:"nextSince,omitempty"`
	NextSinceID string `json:"nextSinceId,omitempty"`
}

// Sync returns one page of the account state: the full list of its chats
// and the messages and tombstones that changed since the given timestamp,
// bounded by limit per list. NextSince carries the cursor for the next
// page (empty when no list is full); the client loops on it until it is
// empty. Page overlap at the cursor is idempotent downstream (upsert by
// id), so resuming with >= never loses or duplicates rows.
//
// Storage failures are returned, never an empty page: emptiness means "end
// of history" to the client, which could then wrongly discard its cache.
func (s *Service) Sync(ctx context.Context, userID string, since time.Time, sinceID string, limit int) (SyncResponse, error) {
	if _, err := s.store.EnsureSelfChat(ctx, userID); err != nil {
		log().Error("failed to ensure self-chat", "err", err)
	}

	// The cursor must be older than every row the response could miss. Taking
	// it after the queries would let rows committed during the request fall
	// behind it and disappear from every later delta. Overlap is harmless:
	// the client applies rows idempotently.
	serverNow := time.Now().UTC()

	// Tombstones are read before the chat list: if a chat is hidden between
	// the two queries, this delta must not contain the chat at all. The other
	// order would return the chat together with its tombstone, and the client
	// would recreate an empty chat whose history is no longer synced.
	deletedChats, deletedChatsPage, err := s.buildDeletedChats(ctx, userID, since, sinceID, limit)
	if err != nil {
		return SyncResponse{}, err
	}

	chats, err := s.store.GetUserChatsE(ctx, userID)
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
		onlineStatus[id] = s.store.IsOnline(id)
	}

	msgPage, err := s.store.MessagesChangedSince(ctx, chatIDs, since, sinceID, limit)
	if err != nil {
		return SyncResponse{}, err
	}
	messages := msgPage.Rows
	if messages == nil {
		messages = []model.Message{}
	}

	threadPage, err := s.store.ThreadMessagesChangedSince(ctx, chatIDs, since, sinceID, limit)
	if err != nil {
		return SyncResponse{}, err
	}
	threadMessages := threadPage.Rows
	if threadMessages == nil {
		threadMessages = []model.Message{}
	}

	s.attachReactions(ctx, messages, userID)
	s.attachReactions(ctx, threadMessages, userID)
	s.attachGroupCallViews(ctx, messages)

	deletedMessages, deletedPage, err := s.buildDeletedMessages(ctx, chatIDs, since, sinceID, limit)
	if err != nil {
		return SyncResponse{}, err
	}

	nextSince, nextSinceID := nextSyncCursor(
		cursorPage{msgPage.NextSince, msgPage.NextID, msgPage.HasMore},
		cursorPage{threadPage.NextSince, threadPage.NextID, threadPage.HasMore},
		cursorPage{deletedPage.NextSince, deletedPage.NextID, deletedPage.HasMore},
		cursorPage{deletedChatsPage.NextSince, deletedChatsPage.NextID, deletedChatsPage.HasMore},
	)

	chatViews, err := s.buildChats(ctx, chats, userID, onlineStatus)
	if err != nil {
		return SyncResponse{}, err
	}
	maskBlockedSyncPresence(chatViews, blocked)

	return SyncResponse{
		ServerNow:       serverNow,
		Chats:           chatViews,
		Messages:        messages,
		ThreadMessages:  threadMessages,
		DeletedMessages: deletedMessages,
		DeletedChats:    deletedChats,
		OnlineStatus:    onlineStatus,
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
	users := s.store.GetUsersFullByIDs(ctx, ids)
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
	bots := s.store.GetBotsByUserIDs(ctx, botIDs)
	files := s.store.GetFilesByIDs(ctx, fileIDs)
	pins := s.store.GetPinnedMessageIDsByChats(ctx, chatIDs)

	// A private row shows when the peer was last around. Groups keep the
	// member count, so only peers of direct chats need the trail.
	privateMemberIDs := make([]string, 0)
	for _, chat := range chats {
		if chat.Type == callChatTypePrivate {
			privateMemberIDs = append(privateMemberIDs, chat.Members...)
		}
	}
	lastSeen := s.store.LastSeenByUserIDs(ctx, privateMemberIDs)

	state, err := s.loadChatListState(ctx, viewerID, chatIDs)
	if err != nil {
		return nil, err
	}

	for _, chat := range chats {
		view := s.enrichSyncChat(chat, users, bots, files, pins, lastSeen, onlineStatus, state)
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
) ChatView {

	view := ChatView{
		ID: chat.ID, Type: chat.Type, Name: chat.Name, OwnerID: chat.OwnerID,
		BotID: chat.BotID, IsBotChat: chat.BotID != "", BotEncryptionMode: chat.BotEncryptionMode,
		CreatedAt:      chat.CreatedAt,
		HostedRemotely: chat.RemoteServer != "",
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
			online = s.store.IsOnline(memberID)
		}
		memberView := MemberView{ID: memberID, Nick: nick, Online: online}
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

	return view
}

func (s *Service) buildDeletedMessages(
	ctx context.Context,
	chatIDs []string,
	since time.Time,
	sinceID string,
	limit int,
) ([]SyncDeletedMessageDTO, store.DeltaPage[model.DeletedMessage], error) {

	page, err := s.store.DeletedMessagesSince(ctx, chatIDs, since, sinceID, limit)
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

	page, err := s.store.DeletedChatsSince(ctx, userID, since, sinceID, limit)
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

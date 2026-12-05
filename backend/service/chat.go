package service

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"fast_chat/model"
	"fast_chat/sse"
	"fast_chat/store"
)

const (
	groupNameField  = "name"
	groupNameMaxLen = 60
	chatTypeGroup   = "group"
	// MaxGroupMembers bounds one request's work: every member costs a
	// block check and a lookup, so an unbounded memberIDs list would tie up
	// the small SQLite pool for the whole edit of a 1MB body.
	MaxGroupMembers = 1000
)

// Realtime event names and event payload keys shared across the chat domain.
const (
	eventUserStatusChanged = "user_status_changed"
	eventChatCreated       = "chat_created"
	eventChatUpdated       = "chat_updated"
	eventChatDeleted       = "chat_deleted"
	eventChatMemberAdded   = "chat_member_added"
	eventChatMemberRemoved = "chat_member_removed"
	eventChatPinned        = "chat_pinned"
	eventBotCallbackAnswer = "bot_callback_answer"

	keyUserID     = "userId"
	keyChatID     = "chatId"
	keyOnline     = "online"
	keyLastSeenAt = "lastSeenAt"
	keyChat       = "chat"
	keyPinned     = "pinned"
)

// Chat domain errors. Handlers map a specific error to an HTTP status and a
// stable user-facing message; the service never depends on the transport.
var (
	ErrChatNotFound     = errors.New("chat not found")
	ErrWithUserRequired = errors.New("withUserId required for private chat")
	ErrChatWithSelf     = errors.New("cannot chat with yourself")
	ErrUserNotFound     = errors.New("user not found")
	ErrGroupNameInvalid = errors.New("group name must be 1-60 characters")
	ErrDeleteGroupChat  = errors.New("group chats are deleted for everyone")
	ErrDeleteSelfChat   = errors.New("the favorites chat cannot be deleted")
	ErrTooManyMembers   = errors.New("too many members")
	ErrGroupRemoteMemb  = errors.New("group chat members must be on the same server")
	ErrUserIDRequired   = errors.New("userId required")
	ErrRemoteMember     = errors.New("members must be on the same server")
	ErrFileIDRequired   = errors.New("fileId required")
	ErrFileNotFound     = errors.New("file not found")
)

// GroupMemberNotFoundError carries the offending member ID so the transport
// can echo it back verbatim ("user not found: <id>").
type GroupMemberNotFoundError struct{ ID string }

func (e *GroupMemberNotFoundError) Error() string { return "user not found: " + e.ID }

// MemberView is the transport-neutral member descriptor used by chat views
// and SSE events.
type MemberView struct {
	ID          string `json:"id"`
	Username    string `json:"username"`
	Nick        string `json:"nick"`
	DisplayName string `json:"displayName,omitempty"`
	IsBot       bool   `json:"isBot,omitempty"`
	Online      bool   `json:"online,omitempty"`
	AvatarURL   string `json:"avatarUrl,omitempty"`
	// LastSeenAt is filled for the members of a private chat only. A group
	// view is shared with everyone in it, and a coarse "last seen" there
	// would leak activity that the row has no use for.
	LastSeenAt *time.Time `json:"lastSeenAt,omitempty"`
}

// ChatView is the transport-neutral enriched chat descriptor. Its JSON shape
// matches the pre-migration handler DTO so SSE events and HTTP payloads stay
// byte-identical during the migration.
type ChatView struct {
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
	// ActiveGroupCall renders the "call in progress" badge and lets a page
	// load resume the call screen without waiting for an SSE event.
	ActiveGroupCall *GroupCallView `json:"activeGroupCall,omitempty"`
	// HostedRemotely marks a replica chat. The client uses it instead of
	// guessing from member domains.
	HostedRemotely bool `json:"hostedRemotely,omitempty"`
}

// chatListState carries the per-user fields of a chat list. The fields are
// loaded in batches so a list never costs a query per chat.
type chatListState struct {
	lastMessages map[string]*model.LastMessage
	unreadCounts map[string]int
	activeCalls  map[string]*model.GroupCall
	pinnedAt     map[string]time.Time
}

// loadChatListState loads the last message, unread counter and pin instant of
// the given chats. An empty userID skips the user-specific fields; those are
// never shipped to SSE broadcasts, where one view goes to every member.
func (s *Service) loadChatListState(ctx context.Context, userID string, chatIDs []string) (chatListState, error) {
	state := chatListState{
		lastMessages: make(map[string]*model.LastMessage, len(chatIDs)),
		unreadCounts: make(map[string]int, len(chatIDs)),
		pinnedAt:     make(map[string]time.Time, len(chatIDs)),
		activeCalls:  make(map[string]*model.GroupCall, len(chatIDs)),
	}
	if len(chatIDs) == 0 {
		return state, nil
	}

	raw, err := s.store.LastMessagesByChats(ctx, chatIDs)
	if err != nil {
		return state, err
	}

	messageIDs := make([]string, 0, len(raw))
	for _, msg := range raw {
		messageIDs = append(messageIDs, msg.ID)
	}

	files, err := s.store.GetMessageFilesBatch(ctx, messageIDs)
	if err != nil {
		return state, err
	}

	for _, msg := range raw {
		state.lastMessages[msg.ChatID] = lastMessageView(msg, files[msg.ID])
	}

	activeCalls, err := s.store.ActiveGroupCallsByChats(ctx, chatIDs)
	if err != nil {
		return state, err
	}
	state.activeCalls = activeCalls

	if userID == "" {
		return state, nil
	}

	unread, err := s.store.UnreadCountsByChats(ctx, userID, chatIDs)
	if err != nil {
		return state, err
	}
	state.unreadCounts = unread

	pinned, err := s.store.PinnedChatsByUser(ctx, userID)
	if err != nil {
		return state, err
	}

	for _, chatID := range chatIDs {
		if at, ok := pinned[chatID]; ok {
			state.pinnedAt[chatID] = at
		}
	}

	return state, nil
}

// lastMessageTextMaxRunes bounds the preview text. The client ellipsizes the
// row, so a longer body only bloats every sync response.
const lastMessageTextMaxRunes = 120

// previewFileKinds is the deterministic priority of the file kinds in a
// preview: a message with a photo and a document is a photo message.
var previewFileKinds = []string{"photo", "video", "audio", "file"}

// lastMessageView builds the chat list preview. Encrypted text stays on the
// server as ciphertext, so only the client can fill it in.
func lastMessageView(msg *model.Message, files []model.FileInfo) *model.LastMessage {
	kind := keyText
	switch {
	case msg.Location != nil:
		kind = keyLocation
	case len(files) > 0:
		kind = previewFileKind(files)
	}

	text := ""
	if !msg.Encrypted {
		text = previewText(msg.Text)
	}

	return &model.LastMessage{
		ID:        msg.ID,
		FromID:    msg.FromID,
		CreatedAt: msg.CreatedAt,
		Encrypted: msg.Encrypted,
		Kind:      kind,
		Text:      text,
	}
}

// previewFileKind picks one kind regardless of the order the attachments were
// loaded in: GetMessageFilesBatch uses an unordered query, so files[0] could
// flip between syncs.
func previewFileKind(files []model.FileInfo) string {
	present := make(map[string]struct{}, len(files))
	for i := range files {
		present[files[i].FileType] = struct{}{}
	}

	for _, kind := range previewFileKinds {
		if _, ok := present[kind]; ok {
			return kind
		}
	}

	return "file"
}

// previewText strips control and bidi characters and truncates the text to
// the preview limit without splitting a multi-byte rune.
func previewText(text string) string {
	cleaned := make([]rune, 0, min(len(text), lastMessageTextMaxRunes))

	for _, r := range text {
		if unicode.IsControl(r) || isBidiControl(r) {
			continue
		}

		cleaned = append(cleaned, r)
		if len(cleaned) == lastMessageTextMaxRunes {
			break
		}
	}

	return string(cleaned)
}

func isBidiControl(r rune) bool {
	return (r >= 0x202A && r <= 0x202E) || (r >= 0x2066 && r <= 0x2069)
}

// applyChatListState copies the per-user fields into a view.
func applyChatListState(view *ChatView, chatID string, state chatListState) {
	view.LastMessage = state.lastMessages[chatID]
	view.UnreadCount = state.unreadCounts[chatID]

	if at, ok := state.pinnedAt[chatID]; ok {
		pinnedAt := at
		view.PinnedAt = &pinnedAt
	}
	if call, ok := state.activeCalls[chatID]; ok {
		callView := groupCallView(call)
		view.ActiveGroupCall = &callView
	}
}

// IsMember reports whether userID is a member of chat.
func IsMember(chat *model.Chat, userID string) bool {
	return slices.Contains(chat.Members, userID)
}

// IsOwner reports whether userID owns chat.
func IsOwner(chat *model.Chat, userID string) bool {
	return chat.OwnerID != "" && chat.OwnerID == userID
}

// Chat loads a chat by ID.
func (s *Service) Chat(ctx context.Context, chatID string) (*model.Chat, error) {
	chat, ok := s.store.GetChat(ctx, chatID)
	if !ok {
		return nil, ErrChatNotFound
	}

	return chat, nil
}

// EnrichChatFromNicks builds a ChatView, resolving avatar URL, member nicks
// and online status from the store. When nicks is non-nil it is used as a
// ready-made nick lookup; the member profiles themselves are loaded in one
// batched query, not per member. Empty viewerID skips the per-user fields.
func (s *Service) EnrichChatFromNicks(ctx context.Context, chat *model.Chat, nicks map[string]string, viewerID string) ChatView {
	state, err := s.loadChatListState(ctx, viewerID, []string{chat.ID})
	if err != nil {
		log().Warn("failed to load the chat list state", "chatID", chat.ID, "err", err)
	}

	return s.enrichChatFromNicks(ctx, chat, nicks, state, nil)
}

// enrichChatFromNicks builds the view from an already loaded list state. A
// nil lastSeen map asks for the trail of a direct chat; a list path passes
// one batch for all chats.
func (s *Service) enrichChatFromNicks(
	ctx context.Context,
	chat *model.Chat,
	nicks map[string]string,
	state chatListState,
	lastSeen map[string]time.Time,
) ChatView {

	view := ChatView{
		ID:                chat.ID,
		Type:              chat.Type,
		Name:              chat.Name,
		OwnerID:           chat.OwnerID,
		BotID:             chat.BotID,
		IsBotChat:         chat.BotID != "",
		BotEncryptionMode: chat.BotEncryptionMode,
		CreatedAt:         chat.CreatedAt,
		HostedRemotely:    chat.RemoteServer != "",
	}

	if chat.AvatarFileID != "" {
		if f, err := s.store.GetFile(ctx, chat.AvatarFileID); err == nil {
			view.AvatarURL = f.ToFileInfo().URL
		}
	}

	if chat.BotID != "" {
		if bot, ok := s.store.GetBot(ctx, chat.BotID); ok {
			view.BotEncryptionMode = bot.EncryptionMode
		}
	}

	if ids, err := s.store.GetPinnedMessageIDs(ctx, chat.ID); err == nil {
		view.PinnedMessageIDs = ids
	}

	users := s.store.GetUsersFullByIDs(ctx, chat.Members)

	// The last-seen trail explains an absent peer in a direct chat. Groups
	// keep the member count instead, and bots are always "bot" no matter
	// when their API last answered.
	if chat.Type == callChatTypePrivate && lastSeen == nil {
		lastSeen = s.store.LastSeenByUserIDs(ctx, chat.Members)
	}

	for _, member := range chat.Members {
		nick, ok := nicks[member]
		profile := users[member]
		avatarURL := ""
		if profile != nil {
			if !ok {
				nick = profile.Username
			}
			if profile.AvatarFileID != "" {
				avatarURL = "/api/files/" + profile.AvatarFileID
			}
		} else if !ok {
			nick = member
		}

		memberView := MemberView{ID: member, Nick: nick, Online: s.store.IsOnline(member), AvatarURL: avatarURL}
		if profile != nil {
			memberView.Username = profile.Username
			memberView.DisplayName = profile.DisplayName
			memberView.IsBot = profile.IsBot
		}
		if chat.Type == callChatTypePrivate && !memberView.IsBot {
			if seen, ok := lastSeen[member]; ok && !seen.IsZero() {
				seen := seen
				memberView.LastSeenAt = &seen
			}
		}
		view.Members = append(view.Members, memberView)
	}

	applyChatListState(&view, chat.ID, state)
	if call, ok := state.activeCalls[chat.ID]; ok {
		live := s.groupCallViewWithLive(ctx, call)
		view.ActiveGroupCall = &live
	}

	return view
}

// EnrichChat builds the chat-wide view used by broadcasts. It never carries
// the per-user fields (unread counter, pin instant): one broadcast view goes
// to every member, so those fields would leak or reset their state.
func (s *Service) EnrichChat(ctx context.Context, chat *model.Chat) ChatView {
	return s.EnrichChatFromNicks(ctx, chat, nil, "")
}

// ChatViewFor builds the view a specific user may see: the enriched chat with
// the per-user fields and the presence of a blocked private peer masked. The
// profile itself stays — the chat row still has to render — but online state is
// a live channel a block must close, or the blocker keeps leaking activity to
// the blocked user.
func (s *Service) ChatViewFor(ctx context.Context, c *model.Chat, viewerID string) ChatView {
	view := s.EnrichChatFromNicks(ctx, c, nil, viewerID)
	s.maskBlockedPeerPresence(ctx, &view, viewerID)

	return view
}

func (s *Service) maskBlockedPeerPresence(ctx context.Context, view *ChatView, viewerID string) {
	if viewerID == "" || view.Type != callChatTypePrivate {
		return
	}

	for idx := range view.Members {
		if view.Members[idx].ID == viewerID {
			continue
		}

		if s.IsBlockedBetween(ctx, viewerID, view.Members[idx].ID) {
			view.Members[idx].Online = false
			// The block closes the activity channel as well: a precise
			// "last seen" would keep reporting the peer the blocker asked
			// to hear nothing from.
			view.Members[idx].LastSeenAt = nil
		}
	}
}

// maskBlockedSyncPresence applies a preloaded block set to the chat list of
// one sync response. The online map is masked separately; this pass clears
// the last-seen instant, which is present only on direct chats.
func maskBlockedSyncPresence(views []SyncChatDTO, blocked map[string]struct{}) {
	if len(blocked) == 0 {
		return
	}

	for idx := range views {
		if views[idx].Type != callChatTypePrivate {
			continue
		}
		for memberIdx := range views[idx].Members {
			member := &views[idx].Members[memberIdx]
			if _, ok := blocked[member.ID]; ok {
				member.Online = false
				member.LastSeenAt = nil
			}
		}
	}
}

// GetChats returns the enriched views of all chats a user belongs to.
func (s *Service) GetChats(ctx context.Context, userID string) []ChatView {
	views, err := s.GetChatsE(ctx, userID)
	if err != nil {
		log().Warn("failed to list the chats", "userID", userID, "err", err)

		return []ChatView{}
	}

	return views
}

// GetChatsE reports a storage failure instead of answering with an empty list:
// for the client "no chats" and "the query failed" must not look the same.
func (s *Service) GetChatsE(ctx context.Context, userID string) ([]ChatView, error) {
	chats, err := s.store.GetUserChatsE(ctx, userID)
	if err != nil {
		return nil, err
	}

	chatIDs, memberIDs := collectChatAndMemberIDs(chats)

	nicks := s.store.GetUsersByIDs(ctx, memberIDs)

	state, err := s.loadChatListState(ctx, userID, chatIDs)
	if err != nil {
		return nil, err
	}

	privateMemberIDs := make([]string, 0)
	for _, c := range chats {
		if c.Type == callChatTypePrivate {
			privateMemberIDs = append(privateMemberIDs, c.Members...)
		}
	}
	lastSeen := s.store.LastSeenByUserIDs(ctx, privateMemberIDs)

	out := make([]ChatView, 0, len(chats))
	for _, c := range chats {
		view := s.enrichChatFromNicks(ctx, c, nicks, state, lastSeen)
		s.maskBlockedPeerPresence(ctx, &view, userID)
		out = append(out, view)
	}

	return out, nil
}

// BroadcastUserStatus notifies all chat partners of a user's online status.
// Partners in a block with the user are skipped: presence must not reach
// someone who asked for no contact.
func (s *Service) BroadcastUserStatus(ctx context.Context, userID string, online bool) {
	chats := s.store.GetUserChats(ctx, userID)

	// lastSeenAt is durable session activity, not the instant of the
	// disconnect: a later sync must yield the same value or the header would
	// change its bucket on a refetch. Bots have no sessions and never carry
	// the field.
	var lastSeen time.Time
	if !online {
		if user, ok := s.store.GetUserByID(ctx, userID); ok && !user.IsBot {
			lastSeen = s.store.LastSeenByUserIDs(ctx, []string{userID})[userID]
		}
	}

	// Only a direct-chat recipient may receive the instant. Computing this
	// per recipient instead of reordering the chats keeps a block in a
	// direct chat from silencing the group presence the recipient saw
	// before.
	privateEligible := make(map[string]bool)
	blockedInPrivate := make(map[string]bool)
	for _, chat := range chats {
		if chat.Type != callChatTypePrivate {
			continue
		}
		for _, memberID := range chat.Members {
			if memberID == userID {
				continue
			}
			if s.IsBlockedBetween(ctx, userID, memberID) {
				blockedInPrivate[memberID] = true
			} else {
				privateEligible[memberID] = true
			}
		}
	}

	notified := make(map[string]bool)
	for _, chat := range chats {
		isPrivate := chat.Type == callChatTypePrivate
		for _, memberID := range chat.Members {
			if memberID == userID || notified[memberID] {
				continue
			}
			if isPrivate && blockedInPrivate[memberID] {
				// Do not mark the recipient: a shared group still delivers
				// the transition, just without the private instant.
				continue
			}
			eventData := map[string]any{
				keyUserID: userID,
				keyOnline: online,
			}
			if !online && privateEligible[memberID] && !lastSeen.IsZero() {
				eventData[keyLastSeenAt] = lastSeen
			}
			s.sendEvent(memberID, sse.Event{
				Event: eventUserStatusChanged,
				Data:  eventData,
			})
			notified[memberID] = true
		}
	}
}

// CreatePrivateChat builds a direct chat between two users. Federated peers
// are resolved by their ID; local peers are validated to exist. The returned
// view is the enriched chat ready for the transport response.
func (s *Service) CreatePrivateChat(ctx context.Context, userID, withUserID string, isBot bool) (ChatView, error) {
	if withUserID == "" {
		return ChatView{}, ErrWithUserRequired
	}

	if withUserID == userID {
		return ChatView{}, ErrChatWithSelf
	}
	if s.IsBlockedBetween(ctx, userID, withUserID) {
		return ChatView{}, ErrUserBlocked
	}

	remoteServer := s.remoteServerFromID(withUserID)
	if remoteServer == s.cfg.Server.Domain {
		remoteServer = ""
	}

	if remoteServer == "" {
		target, ok := s.store.GetUserByID(ctx, withUserID)
		if !ok {
			return ChatView{}, ErrUserNotFound
		}
		if target.IsBot {
			return s.OpenBotChat(ctx, userID, target.Username)
		}
	}

	chat, err := s.store.CreateChat(ctx, userID, withUserID, remoteServer)
	if err != nil {
		return ChatView{}, err
	}

	// Only the opener's own tombstone is cleared. The other side keeps the
	// chat hidden until a real message arrives: merely opening a dialog must
	// not resurrect it in their list.
	if err := s.store.ClearChatDeletes(ctx, chat.ID, userID); err != nil {
		return ChatView{}, err
	}

	// isBot is a client hint, not proof: only an authoritative lookup (a local
	// bot account or the peer's bot metadata) may mark a chat as a bot chat.
	// Trusting the flag would let a caller downgrade a normal E2EE dialog to
	// plaintext by claiming the peer is a server-mode bot.
	if isBot && remoteServer != "" {
		if mode, ok := s.remoteBotEncryptionMode(ctx, withUserID, remoteServer); ok {
			if err := s.store.SetChatBot(ctx, chat.ID, withUserID, mode); err != nil {
				return ChatView{}, err
			}
			chat.BotID = withUserID
			chat.BotEncryptionMode = mode
		}
	}

	view := s.ChatViewFor(ctx, chat, userID)
	s.sendEvent(userID, sse.Event{Event: eventChatCreated, Data: view})

	if remoteServer == "" {
		s.sendEvent(withUserID, sse.Event{Event: eventChatCreated, Data: s.EnrichChat(ctx, chat)})
	}

	return view, nil
}

// CreateGroupChat validates and creates a group chat, then notifies all
// members over the realtime hub. Group members must be local to this server.
func (s *Service) CreateGroupChat(ctx context.Context, ownerID, name string, memberIDs []string) (ChatView, error) {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > groupNameMaxLen {
		return ChatView{}, ErrGroupNameInvalid
	}

	// Reject before the per-member block checks and lookups below.
	if len(memberIDs) > MaxGroupMembers {
		return ChatView{}, ErrTooManyMembers
	}

	seen := make(map[string]struct{}, len(memberIDs)+1)
	cleaned := make([]string, 0, len(memberIDs)+1)

	for _, memberID := range memberIDs {
		if memberID == "" {
			continue
		}

		if _, ok := seen[memberID]; ok {
			continue
		}

		if s.IsBlockedBetween(ctx, ownerID, memberID) {
			return ChatView{}, ErrUserBlocked
		}

		seen[memberID] = struct{}{}
		cleaned = append(cleaned, memberID)
	}

	remoteDomains := make(map[string]struct{})
	for _, memberID := range cleaned {
		remoteServer := s.remoteServerFromID(memberID)
		if remoteServer != "" && remoteServer != s.cfg.Server.Domain {
			if s.fed == nil {
				return ChatView{}, ErrGroupRemoteMemb
			}
			remoteDomains[remoteServer] = struct{}{}
			continue
		}

		if _, ok := s.store.GetUserByID(ctx, memberID); !ok {
			return ChatView{}, &GroupMemberNotFoundError{ID: memberID}
		}
	}

	chat, err := s.store.CreateGroupChat(ctx, name, ownerID, cleaned, "")
	if err != nil {
		return ChatView{}, err
	}

	view := s.ChatViewFor(ctx, chat, ownerID)
	eventView := s.EnrichChat(ctx, chat)
	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatCreated, Data: eventView})
	}
	for domain := range remoteDomains {
		body := map[string]any{
			"chatId":       chat.ID,
			groupNameField: chat.Name,
			"ownerId":      ownerID,
			"members":      chat.Members,
		}
		s.queueFederation(ctx, domain, "POST", "/api/federated/groups", body)
	}

	return view, nil
}

// UpdateChatName trims, validates and persists a group chat name, then
// notifies all members, returning the enriched view for the transport response.
func (s *Service) UpdateChatName(ctx context.Context, chatID, name string) (ChatView, error) {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > groupNameMaxLen {
		return ChatView{}, ErrGroupNameInvalid
	}

	updated, err := s.store.UpdateChatName(ctx, chatID, name)
	if err != nil {
		return ChatView{}, err
	}

	view := s.ChatViewFor(ctx, updated, updated.OwnerID)
	eventView := s.EnrichChat(ctx, updated)
	for _, memberID := range updated.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatUpdated, Data: eventView})
	}
	if updated.RemoteServer == "" && s.fed != nil {
		seen := make(map[string]struct{})
		for _, memberID := range updated.Members {
			domain := s.remoteServerFromID(memberID)
			if domain == "" || domain == s.cfg.Server.Domain {
				continue
			}
			if _, ok := seen[domain]; ok {
				continue
			}
			seen[domain] = struct{}{}
			s.queueFederation(ctx, domain, "PATCH", "/api/federated/groups/"+updated.ID,
				map[string]string{groupNameField: updated.Name})
		}
	}

	return view, nil
}

// DeleteChat removes a chat and notifies all former members.
func (s *Service) DeleteChat(ctx context.Context, chat *model.Chat) error {
	domains := make(map[string]struct{})
	if chat.RemoteServer == "" && s.fed != nil {
		for _, memberID := range chat.Members {
			domain := s.remoteServerFromID(memberID)
			if domain != "" && domain != s.cfg.Server.Domain {
				domains[domain] = struct{}{}
			}
		}
	}
	if call, ok := s.store.GetActiveGroupCall(ctx, chat.ID); ok &&
		!s.groupCallIsReplica(call) &&
		s.livekit != nil && s.cfg != nil && s.cfg.LiveKit.Enabled {

		if err := s.livekit.CloseRoom(ctx, call.Room); err != nil {
			log().Warn("failed to close the group call room", "room", call.Room, "err", err)
		}
	}
	if err := s.store.DeleteChat(ctx, chat.ID); err != nil {
		return err
	}
	for domain := range domains {
		s.queueFederation(ctx, domain, "DELETE", "/api/federated/groups/"+chat.ID, nil)
	}

	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatDeleted, Data: map[string]string{keyChatID: chat.ID}})
	}

	return nil
}

// DeleteChatForUser hides a private chat for one member and notifies that
// member. The other side keeps the chat; reopening it or receiving a new
// message clears the tombstone.
func (s *Service) DeleteChatForUser(ctx context.Context, chatID, userID string) error {
	chat, ok := s.store.GetChat(ctx, chatID)
	if !ok {
		return ErrChatNotFound
	}

	if chat.Type == chatTypeGroup {
		return ErrDeleteGroupChat
	}

	if chat.Type == "self" {
		return ErrDeleteSelfChat
	}

	if !IsMember(chat, userID) {
		return ErrChatNotFound
	}

	if err := s.store.HideChatForUser(ctx, chatID, userID); err != nil {
		return err
	}

	s.sendEvent(userID, sse.Event{Event: eventChatDeleted, Data: map[string]string{keyChatID: chatID}})

	return nil
}

// AddChatMember validates the invitee, adds them to the group and notifies
// all members.
func (s *Service) AddChatMember(ctx context.Context, chatID, userID string) (ChatView, error) {
	if userID == "" {
		return ChatView{}, ErrUserIDRequired
	}

	chat, ok := s.store.GetChat(ctx, chatID)
	if !ok {
		return ChatView{}, ErrChatNotFound
	}

	// Adding is the same reach as creating: a group must not become a way
	// around a block, so the owner's pair with the invitee is checked here
	// like CreateGroupChat does.
	if s.IsBlockedBetween(ctx, chat.OwnerID, userID) {
		return ChatView{}, ErrUserBlocked
	}

	remoteServer := s.remoteServerFromID(userID)
	if remoteServer != "" && remoteServer != s.cfg.Server.Domain {
		if s.fed == nil {
			return ChatView{}, ErrRemoteMember
		}
	} else if target, ok := s.store.GetUserByID(ctx, userID); !ok {
		return ChatView{}, ErrUserNotFound
	} else if target.IsBot {
		// Bot chats are 1-1 by design: a group bot has no bot_chats row,
		// cannot read the group, and only leaks file access.
		return ChatView{}, ErrBotGroupMember
	}

	if err := s.store.AddChatMember(ctx, chatID, userID, 0); err != nil {
		return ChatView{}, err
	}

	updated, ok := s.store.GetChat(ctx, chatID)
	if !ok {
		return ChatView{}, ErrChatNotFound
	}

	view := s.ChatViewFor(ctx, updated, updated.OwnerID)
	eventView := s.EnrichChat(ctx, updated)
	for _, memberID := range updated.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatMemberAdded, Data: map[string]any{
			keyChatID: chatID,
			keyUserID: userID,
			keyChat:   eventView,
		}})
	}
	s.groupCallMembershipChanged(ctx, chatID)

	if s.fed != nil {
		if updated.RemoteServer != "" {
			// A replica must tell the owner; the owner is authoritative for
			// the membership and relays it to the other servers. Sending the
			// whole member snapshot here would let a replica remove members,
			// so only the addition is reported.
			s.queueFederation(ctx, updated.RemoteServer, "POST",
				"/api/federated/groups/"+url.PathEscape(chatID)+"/members",
				map[string]any{keyUserID: userID})
		} else {
			// Any membership change on a locally owned group goes to every
			// peer, not only when the added user is remote: a locally added
			// member must be visible to the neighbours too.
			seen := make(map[string]struct{})
			for _, memberID := range updated.Members {
				domain := s.remoteServerFromID(memberID)
				if domain == "" || domain == s.cfg.Server.Domain {
					continue
				}
				if _, ok := seen[domain]; ok {
					continue
				}
				seen[domain] = struct{}{}
				s.replicateGroupMembership(ctx, updated, domain)
			}
		}
	}

	return view, nil
}

// RemoveChatMember removes a member (or lets them leave) and notifies the
// group; the removed peer also receives a chat_deleted tombstone.
func (s *Service) RemoveChatMember(ctx context.Context, chatID, targetUserID, actorID string) (ChatView, error) {
	before, _ := s.store.GetChat(ctx, chatID)

	if err := s.store.RemoveChatMember(ctx, chatID, targetUserID); err != nil {
		if errors.Is(err, store.ErrNotMember) {
			return ChatView{}, ErrUserNotFound
		}

		return ChatView{}, err
	}

	updated, ok := s.store.GetChat(ctx, chatID)
	if !ok {
		return ChatView{}, ErrChatNotFound
	}

	// A removed member must leave the SFU immediately, not when the token
	// expires. The participant_left webhook updates the count afterwards.
	// A replica's room is hosted by its owner: only the owner may evict.
	if s.livekit != nil && s.cfg != nil && s.cfg.LiveKit.Enabled {
		if call, ok := s.store.GetActiveGroupCall(ctx, chatID); ok && !s.groupCallIsReplica(call) {
			if err := s.livekit.RemoveParticipant(ctx, call.Room, targetUserID); err != nil {
				log().Warn("failed to remove the member from the group call", "room", call.Room, "user", targetUserID, "err", err)
			}
		}
	}

	view := s.ChatViewFor(ctx, updated, actorID)
	eventView := s.EnrichChat(ctx, updated)
	for _, memberID := range updated.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatMemberRemoved, Data: map[string]any{
			keyChatID: chatID,
			keyUserID: targetUserID,
			keyChat:   eventView,
			"isLeave": targetUserID == actorID,
		}})
	}

	s.sendEvent(targetUserID, sse.Event{Event: eventChatDeleted, Data: map[string]string{keyChatID: chatID}})
	s.groupCallMembershipChanged(ctx, chatID)

	if s.fed != nil && before != nil {
		if before.RemoteServer != "" {
			// A replica has to tell the owner about a leave/removal too;
			// otherwise the owner keeps federating the group to a user who
			// left and the next membership sync re-adds them.
			s.queueFederation(ctx, before.RemoteServer, "DELETE",
				"/api/federated/groups/"+chatID+"/members/"+url.PathEscape(targetUserID), nil)
		} else {
			seen := make(map[string]struct{})
			for _, memberID := range before.Members {
				domain := s.remoteServerFromID(memberID)
				if domain == "" || domain == s.cfg.Server.Domain {
					continue
				}
				if _, ok := seen[domain]; ok {
					continue
				}
				seen[domain] = struct{}{}
				s.queueFederation(ctx, domain, "DELETE",
					"/api/federated/groups/"+chatID+"/members/"+url.PathEscape(targetUserID), nil)
			}
		}
	}
	return view, nil
}

// UpdateChatAvatar validates the file reference, persists it as the group
// avatar and notifies all members.
func (s *Service) UpdateChatAvatar(ctx context.Context, chatID, fileID string) (ChatView, error) {
	if fileID == "" {
		return ChatView{}, ErrFileIDRequired
	}

	if _, err := s.store.GetFile(ctx, fileID); err != nil {
		return ChatView{}, ErrFileNotFound
	}

	updated, err := s.store.UpdateChatAvatar(ctx, chatID, fileID)
	if err != nil {
		return ChatView{}, err
	}

	view := s.ChatViewFor(ctx, updated, updated.OwnerID)
	eventView := s.EnrichChat(ctx, updated)
	for _, memberID := range updated.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatUpdated, Data: eventView})
	}

	return view, nil
}

// collectChatAndMemberIDs returns the deduplicated chat and member ID lists
// for a set of chats. Duplicated in sync (A6) until the sync domain is
// ported to the service layer.
func collectChatAndMemberIDs(chats []*model.Chat) ([]string, []string) {
	seenChats := make(map[string]struct{}, len(chats))
	chatIDs := make([]string, 0, len(chats))

	for _, chat := range chats {
		if _, ok := seenChats[chat.ID]; ok {
			continue
		}

		seenChats[chat.ID] = struct{}{}
		chatIDs = append(chatIDs, chat.ID)
	}

	seenMembers := make(map[string]struct{}, len(chats)*2)
	memberIDs := make([]string, 0, len(chats)*2)

	for _, chat := range chats {
		for _, member := range chat.Members {
			if _, ok := seenMembers[member]; ok {
				continue
			}

			seenMembers[member] = struct{}{}
			memberIDs = append(memberIDs, member)
		}
	}

	return chatIDs, memberIDs
}

// RemoteServerFromID extracts the server domain from a federated user ID
// ("nick:domain"). Moved here from handler/federation.go; remaining local
// callers (keys/typing) will follow in later migration steps.
func RemoteServerFromID(id string) string {
	if idx := strings.Index(id, ":"); idx != -1 && idx < len(id)-1 {
		domain := id[idx+1:]
		if _, err := url.Parse("//" + domain); err != nil {
			return ""
		}

		if strings.ContainsAny(domain, "/@?#") {
			return ""
		}

		if !IsValidRemoteDomain(domain) {
			return ""
		}

		return domain
	}

	return ""
}

// IsValidRemoteDomain rejects loopback, private and link-local targets so
// federated URLs can never be pointed at internal infrastructure.
//
// The input may carry a port ("example.com:8080", "127.0.0.1:8080",
// "[::1]:8080"): only the host part is validated. Numeric IP bypasses in
// decimal, octal, hexadecimal and single-integer (inet_aton) forms are
// resolved to the address they denote before the check.
//
// Production default denies private targets. Local multi-instance setups and
// the federation integration harness opt in via
// config Federation.AllowPrivateAddresses and the *WithOverride helpers below.
func IsValidRemoteDomain(domain string) bool {
	return IsValidRemoteDomainFor(domain, false)
}

// IsValidRemoteDomainFor is IsValidRemoteDomain with an explicit override for
// private targets. allowPrivate lifts only the IP-range check (loopback,
// private, link-local, unspecified, multicast, localhost name); syntactic
// checks (empty host, userinfo, path, query) always apply.
func IsValidRemoteDomainFor(domain string, allowPrivate bool) bool {
	host := remoteHost(domain)
	if host == "" {
		return false
	}

	if strings.ContainsAny(host, "/@?#") {
		return false
	}

	lowered := strings.ToLower(strings.TrimSuffix(host, "."))
	if lowered == "localhost" {
		return allowPrivate
	}

	if ip := parseNumericIP(lowered); ip != nil {
		if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified() || ip.IsMulticast() {
			return allowPrivate
		}
	}

	return true
}

// remoteServerFromID is the service-aware RemoteServerFromID: it honors
// cfg.Federation.AllowPrivateAddresses so loopback-based local setups keep
// working while production stays strict. Nil-safe: nil cfg means no override.
func (s *Service) remoteServerFromID(id string) string {
	return RemoteServerFromIDFor(id, s != nil && s.cfg != nil && s.cfg.Federation.AllowPrivateAddresses)
}

// RemoteServerFromIDFor is RemoteServerFromID with an explicit private-target
// override (see IsValidRemoteDomainFor).
func RemoteServerFromIDFor(id string, allowPrivate bool) string {
	if idx := strings.Index(id, ":"); idx != -1 && idx < len(id)-1 {
		domain := id[idx+1:]
		if _, err := url.Parse("//" + domain); err != nil {
			return ""
		}

		if strings.ContainsAny(domain, "/@?#") {
			return ""
		}

		if !IsValidRemoteDomainFor(domain, allowPrivate) {
			return ""
		}

		return domain
	}

	return ""
}

// remoteHost strips a port and IPv6 brackets from a domain.
func remoteHost(domain string) string {
	domain = strings.TrimSpace(domain)
	if domain == "" {
		return ""
	}

	// Userinfo smuggling ("user@host") must never validate as the host.
	if strings.Contains(domain, "@") {
		return ""
	}

	if strings.HasPrefix(domain, "[") {
		if end := strings.Index(domain, "]"); end != -1 {
			return domain[1:end]
		}

		return domain
	}

	if strings.Count(domain, ":") > 1 {
		// Bare IPv6 literal without brackets or port ("::1"): url.Parse
		// would mis-split it at the last colon, so keep it as-is — but
		// only if it parses as an IP. Anything else with several colons
		// ("evil:127.0.0.1:9000", "a:b:c") is a crafted authority, not a
		// host, and must not validate as a DNS name.
		if net.ParseIP(domain) == nil {
			return ""
		}
		return domain
	}

	if u, err := url.Parse("//" + domain); err == nil {
		if h := u.Hostname(); h != "" {
			return h
		}
	}

	return domain
}

// parseNumericIP parses an IP literal including the inet_aton numeric forms
// net.ParseIP rejects: dotted octal ("0177.0.0.1"), hexadecimal
// ("0x7f.0.0.1") and single-integer ("2130706433", "0x7f000001") forms.
// Returns nil when the host is not a numeric IP (e.g. a DNS name).
func parseNumericIP(host string) net.IP {
	if ip := net.ParseIP(host); ip != nil {
		return ip
	}

	if strings.Contains(host, ":") {
		return nil
	}

	parts := strings.Split(host, ".")
	if len(parts) < 1 || len(parts) > 4 {
		return nil
	}

	nums := make([]uint64, len(parts))

	for idx, part := range parts {
		if part == "" {
			return nil
		}

		num, err := strconv.ParseUint(strings.ToLower(part), 0, 32)
		if err != nil {
			return nil
		}

		nums[idx] = num
	}

	var addr [4]byte

	switch len(nums) {
	case 1:
		if nums[0] > 0xFFFFFFFF {
			return nil
		}

		addr[0] = ipv4Byte(nums[0] >> 24)
		addr[1] = ipv4Byte(nums[0] >> 16)
		addr[2] = ipv4Byte(nums[0] >> 8)
		addr[3] = ipv4Byte(nums[0])
	case 2:
		if nums[0] > 0xFF || nums[1] > 0xFFFFFF {
			return nil
		}

		addr[0] = ipv4Byte(nums[0])
		addr[1] = ipv4Byte(nums[1] >> 16)
		addr[2] = ipv4Byte(nums[1] >> 8)
		addr[3] = ipv4Byte(nums[1])
	case 3:
		if nums[0] > 0xFF || nums[1] > 0xFF || nums[2] > 0xFFFF {
			return nil
		}

		addr[0] = ipv4Byte(nums[0])
		addr[1] = ipv4Byte(nums[1])
		addr[2] = ipv4Byte(nums[2] >> 8)
		addr[3] = ipv4Byte(nums[2])
	case 4:
		for _, num := range nums {
			if num > 0xFF {
				return nil
			}
		}

		addr[0] = ipv4Byte(nums[0])
		addr[1] = ipv4Byte(nums[1])
		addr[2] = ipv4Byte(nums[2])
		addr[3] = ipv4Byte(nums[3])
	}

	return net.IPv4(addr[0], addr[1], addr[2], addr[3])
}

// ipv4Byte keeps the conversion explicit: callers have already bounded the
// component, and the mask makes that contract local to the conversion.
func ipv4Byte(value uint64) byte {
	return byte(value & 0xFF)
}

// replicateGroupMembership sends the authoritative member list to one peer.
// The peer creates the replica or adds the members it is missing.
func (s *Service) replicateGroupMembership(ctx context.Context, chat *model.Chat, domain string) {
	if s.fed == nil {
		return
	}
	body := map[string]any{
		"chatId":       chat.ID,
		groupNameField: chat.Name,
		"ownerId":      chat.OwnerID,
		"members":      chat.Members,
	}
	s.queueFederation(ctx, domain, "POST", "/api/federated/groups", body)
}

func (s *Service) remoteBotEncryptionMode(ctx context.Context, userID, remoteServer string) (string, bool) {
	if s.fed == nil {
		return "", false
	}
	urlStr := s.fed.URL(remoteServer, "/api/federated/users/"+url.PathEscape(userID)+"/public-key")
	data, err := s.fed.Request(ctx, http.MethodGet, urlStr, nil)
	if err != nil {
		return "", false
	}
	var body struct {
		EncryptionMode string `json:"encryptionMode"`
	}
	if err := json.Unmarshal(data, &body); err != nil {
		return "", false
	}
	return body.EncryptionMode, body.EncryptionMode != ""
}

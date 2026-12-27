package service

import (
	"context"
	"errors"
	"net"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"fast_chat/federation"
	"fast_chat/internal/feddomain"
	"fast_chat/internal/ids"
	"fast_chat/model"
	"fast_chat/sse"
	"fast_chat/store"
)

const (
	groupNameField  = "name"
	groupNameMaxLen = 60
	chatTypeGroup   = "group"
	// chatTypePrivate is a chat with exactly two participants.
	chatTypePrivate = "private"
	// chatTypeChannel is a broadcast chat: only the owner and admins may post,
	// everyone else is a read-only subscriber.
	chatTypeChannel = "channel"
	chatTypeSelf    = "self"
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

	keyUserID         = "userId"
	keyType           = "type"
	keyUsername       = "username"
	keyDescription    = "description"
	keyEncryptionMode = "encryptionMode"
	keyChatID         = "chatId"
	keyOnline         = "online"
	keyLastSeenAt     = "lastSeenAt"
	keyChat           = "chat"
	keyPinned         = "pinned"
	keyReplyMarkup    = "replyMarkup"
)

// Chat domain errors. Handlers map a specific error to an HTTP status and a
// stable user-facing message; the service never depends on the transport.
var (
	ErrChatNotFound     = errors.New("chat not found")
	ErrIntentIDInvalid  = errors.New("invalid chat intent id")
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
	// ErrChannelReadOnly refuses a write into a channel from anybody but its
	// owner or admins. The client hides the composer; the server is the gate.
	ErrChannelReadOnly = errors.New("only the channel owner and admins can post")
)

// chatListState carries the per-user fields of a chat list. The fields are
// loaded in batches so a list never costs a query per chat.
type chatListState struct {
	lastMessages  map[string]*model.LastMessage
	unreadCounts  map[string]int
	mentionCounts map[string]int
	activeCalls   map[string]*model.GroupCall
	pinnedAt      map[string]time.Time
}

// loadChatListState loads the last message, unread counter and pin instant of
// the given chats. An empty userID skips the user-specific fields; those are
// never shipped to SSE broadcasts, where one view goes to every member.
func (s *Service) loadChatListState(ctx context.Context, userID string, chatIDs []string) (chatListState, error) {
	state := chatListState{
		lastMessages:  make(map[string]*model.LastMessage, len(chatIDs)),
		unreadCounts:  make(map[string]int, len(chatIDs)),
		mentionCounts: make(map[string]int, len(chatIDs)),
		pinnedAt:      make(map[string]time.Time, len(chatIDs)),
		activeCalls:   make(map[string]*model.GroupCall, len(chatIDs)),
	}
	if len(chatIDs) == 0 {
		return state, nil
	}

	raw, err := s.repos.Chats.LastMessagesByChats(ctx, chatIDs)
	if err != nil {
		return state, err
	}

	messageIDs := make([]string, 0, len(raw))
	for _, msg := range raw {
		messageIDs = append(messageIDs, msg.ID)
	}

	files, err := s.repos.Messages.GetMessageFilesBatch(ctx, messageIDs)
	if err != nil {
		return state, err
	}

	for _, msg := range raw {
		state.lastMessages[msg.ChatID] = lastMessageView(msg, files[msg.ID])
	}

	activeCalls, err := s.repos.GroupCalls.ActiveGroupCallsByChats(ctx, chatIDs)
	if err != nil {
		return state, err
	}
	state.activeCalls = activeCalls

	if userID == "" {
		return state, nil
	}

	unread, err := s.repos.Reads.UnreadCountsByChats(ctx, userID, chatIDs)
	if err != nil {
		return state, err
	}
	state.unreadCounts = unread
	mentions, err := s.repos.Reads.MentionCountsByChats(ctx, userID, chatIDs)
	if err != nil {
		return state, err
	}
	state.mentionCounts = mentions

	pinned, err := s.repos.Chats.PinnedChatsByUser(ctx, userID)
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
	view.MentionCount = state.mentionCounts[chatID]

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

// RoleOf resolves the viewer's role in the chat. chat.Roles is the projection
// loaded with the chat; an empty entry means a row written before roles
// existed, which is a plain member unless the chat row names them owner.
func RoleOf(chat *model.Chat, userID string) string {
	if role, ok := chat.Roles[userID]; ok && role != "" {
		return role
	}
	if chat.Type == chatTypeSelf && IsMember(chat, userID) {
		return store.RoleOwner
	}
	if IsOwner(chat, userID) {
		return store.RoleOwner
	}
	if IsMember(chat, userID) {
		return store.RoleMember
	}

	return ""
}

// CanPost reports whether the viewer may write into the chat. In a channel
// only the owner and its admins may post.
func CanPost(chat *model.Chat, userID string) bool {
	role := RoleOf(chat, userID)
	if role == "" {
		return false
	}
	if chat.Type != chatTypeChannel {
		return true
	}

	return role == store.RoleOwner || role == store.RoleAdmin
}

// CanManage reports whether the viewer may change the chat.
func CanManage(chat *model.Chat, userID string) bool {
	role := RoleOf(chat, userID)
	if role == "" {
		return false
	}
	if chat.Type == chatTypeChannel {
		return role == store.RoleOwner || role == store.RoleAdmin
	}

	return role == store.RoleOwner || IsOwner(chat, userID)
}

// CanManageAdmins reports who may promote or demote admins and delete the
// chat itself: the owner only, in every chat type.
func CanManageAdmins(chat *model.Chat, userID string) bool {
	return IsOwner(chat, userID)
}

// Chat loads a chat by ID.
func (s *Service) Chat(ctx context.Context, chatID string) (*model.Chat, error) {
	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if chat == nil {
		return nil, ErrChatNotFound
	}

	return chat, nil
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
	chats, err := s.repos.Users.GetUserChatsE(ctx, userID)
	if err != nil {
		return nil, err
	}

	chatIDs, memberIDs := collectChatAndMemberIDs(chats)

	nicks := s.repos.Users.GetUsersByIDs(ctx, memberIDs)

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
	lastSeen := s.repos.Presence.LastSeenByUserIDs(ctx, privateMemberIDs)

	out := make([]ChatView, 0, len(chats))
	for _, c := range chats {
		view := s.enrichChatFromNicks(ctx, c, nicks, state, lastSeen, userID)
		s.maskBlockedPeerPresence(ctx, &view, userID)
		out = append(out, view)
	}

	return out, nil
}

// UpdateChatName trims, validates and persists a group chat name, then
// notifies all members, returning the enriched view for the transport response.
func (s *Service) UpdateChatName(ctx context.Context, chatID, name string) (ChatView, error) {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > groupNameMaxLen {
		return ChatView{}, ErrGroupNameInvalid
	}

	updated, err := s.repos.Chats.UpdateChatName(ctx, chatID, name)
	if err != nil {
		return ChatView{}, err
	}

	view := s.ChatViewFor(ctx, updated, updated.OwnerID)
	eventView := s.EnrichChat(ctx, updated)
	for _, memberID := range updated.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatUpdated, Data: eventView})
	}
	if updated.RemoteServer == "" && s.fed != nil {
		path := federation.Path("groups", updated.ID)
		body := map[string]string{groupNameField: updated.Name}
		for _, domain := range s.RelayDomains(updated) {
			s.queueFederation(ctx, domain, "PATCH", path, body)
		}
	}

	return view, nil
}

// DeleteChat removes a chat and notifies all former members.
func (s *Service) DeleteChat(ctx context.Context, chat *model.Chat) error {
	var domains []string
	if chat.RemoteServer == "" && s.fed != nil {
		domains = s.RelayDomains(chat)
	}
	if call, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chat.ID); ok &&
		!s.groupCallIsReplica(call) &&
		s.livekit != nil && s.cfg != nil && s.cfg.LiveKit.Enabled {

		if err := s.livekit.CloseRoom(ctx, call.Room); err != nil {
			log().Warn("failed to close the group call room", "room", call.Room, "err", err)
		}
	}
	if err := s.repos.Chats.DeleteChat(ctx, chat.ID); err != nil {
		return err
	}
	path := federation.Path("groups", chat.ID)
	for _, domain := range domains {
		s.queueFederation(ctx, domain, "DELETE", path, nil)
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
	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return err
	}
	if chat == nil {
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

	if err := s.repos.Chats.HideChatForUser(ctx, chatID, userID); err != nil {
		return err
	}

	s.sendEvent(userID, sse.Event{Event: eventChatDeleted, Data: map[string]string{keyChatID: chatID}})

	return nil
}

// UpdateChatAvatar validates the file reference, persists it as the group
// avatar and notifies all members.
func (s *Service) UpdateChatAvatar(ctx context.Context, chatID, fileID string) (ChatView, error) {
	if fileID == "" {
		return ChatView{}, ErrFileIDRequired
	}

	if _, err := s.repos.Files.GetFile(ctx, fileID); err != nil {
		return ChatView{}, ErrFileNotFound
	}

	updated, err := s.repos.Chats.UpdateChatAvatar(ctx, chatID, fileID)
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

// RemoteServerFromID resolves a federated user id ("nick:domain") to its
// server under the production address policy. An id that is not well formed,
// or whose server is not an allowed target, yields "".
func RemoteServerFromID(id string) string {
	return RemoteServerFromIDFor(id, false)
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
// override (see IsValidRemoteDomainFor). The id is chosen by the client, so
// its shape is checked before the domain is: a nick that is not a plain
// identifier never names an account on another server.
func RemoteServerFromIDFor(id string, allowPrivate bool) string {
	if !ids.ValidUserID(id) {
		return ""
	}

	domain := id[strings.Index(id, ":")+1:]
	if _, err := url.Parse("//" + domain); err != nil {
		return ""
	}
	if strings.ContainsAny(domain, "/@?#") {
		return ""
	}
	if !IsValidRemoteDomainFor(domain, allowPrivate) {
		return ""
	}

	return feddomain.Normalize(domain)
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

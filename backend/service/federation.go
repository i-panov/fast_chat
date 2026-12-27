package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"fast_chat/federation"
	"fast_chat/internal/feddomain"
	"fast_chat/internal/ids"
	"fast_chat/model"
	"fast_chat/sse"
	"fast_chat/store"
)

// Federation domain errors. Handlers map a specific error to an HTTP status and
// a stable user-facing message; the service never depends on the transport.
var (
	ErrFederatedChatMembers     = errors.New("federated chat must have exactly 2 members")
	ErrFederatedMembersNotValid = errors.New("members must belong to federation endpoints")
	ErrFederatedFromNotRemote   = errors.New("fromId does not belong to remote server")
	ErrFederatedAuthorNotRemote = errors.New("message author does not belong to remote server")
	ErrFederatedIDRequired      = errors.New("id is required")
	// ErrFederatedIDInvalid rejects an identifier a peer cannot relay as one
	// path segment. It is permanent by nature, so the catch-up skips such a
	// row instead of pinning the peer's cursor on it.
	ErrFederatedIDInvalid = errors.New("id contains invalid characters")
	// ErrFederatedChatInvalid rejects a chat report that cannot describe a
	// real chat: a type only this server mints, a member that is not a user
	// id, an owner on a third server. The report is attacker-controlled
	// input; a row failing these checks is skipped for good.
	ErrFederatedChatInvalid = errors.New("federated chat report is not valid")
)

const (
	// federatedChatMembers is the required number of members in a federated
	// chat: exactly one local and one remote.
	federatedChatMembers = 2
	// MinSearchRunes is the minimum query length for user search. It is the
	// single source of truth for both local and federated search.
	MinSearchRunes = 2
	// typing event names for federation fan-out.
	federationEventTyping     = "typing"
	federationEventTypingStop = "typing_stop"
	// maxFederatedNickRunes bounds the author nick a peer may store. It
	// matches the local display-name limit.
	maxFederatedNickRunes = 64
)

// federatedAuthorAllowed applies the same trust model as SendFederatedMessage:
// the owner's authors are trusted directly, a peer may act on behalf of its
// own users, and (only for a replica) the owner may relay an author from a
// third server. A locally owned chat must not accept such a relay.
//
// A local author is never covered by the relay branch: the local server owns
// that identity, so letting a peer edit or delete its messages would let any
// peer rewrite the conversation of our own users. The live path clones a
// replica chat with FederatedPeer == RemoteServer == peer, which is exactly
// the state the relay branch accepts, so the local-domain check is the only
// thing standing between a peer and the messages of local users.
func (s *Service) federatedAuthorAllowed(chat *model.Chat, authorID string) bool {
	if UserIDBelongsToServer(authorID, chat.RemoteServer) {
		return true
	}
	if chat.FederatedPeer != "" && UserIDBelongsToServer(authorID, chat.FederatedPeer) {
		return true
	}

	return !chat.LocalChat &&
		chat.FederatedPeer != "" &&
		chat.FederatedPeer == chat.RemoteServer &&
		!s.isLocalUserID(authorID) &&
		containsMember(chat.Members, authorID)
}

// isLocalUserID reports whether userID belongs to this server. A nil config
// (tests, one-shot tools) counts as "not local": the caller only uses this to
// narrow a permission, so the conservative answer is fine.
func (s *Service) isLocalUserID(userID string) bool {
	return s.cfg != nil && UserIDBelongsToServer(userID, s.cfg.Server.Domain)
}

// UserIDBelongsToServer reports whether userID is a federated ID whose domain
// suffix matches serverDomain. The domain starts after the FIRST colon so
// that host:port domains ("nick:localhost:8080") parse consistently with
// RemoteServerFromID.
func UserIDBelongsToServer(userID, serverDomain string) bool {
	idx := strings.Index(userID, ":")
	if idx < 0 || idx == len(userID)-1 {
		return false
	}

	return feddomain.Normalize(userID[idx+1:]) == feddomain.Normalize(serverDomain)
}

// FederatedChatMembersValid checks that exactly one member belongs to the
// remote server and the other to the local server.
func FederatedChatMembersValid(members []string, remoteServer, localServer string) bool {
	if remoteServer == "" || localServer == "" {
		return false
	}

	remoteCount := 0
	localCount := 0

	for _, m := range members {
		switch {
		case UserIDBelongsToServer(m, remoteServer):
			remoteCount++
		case UserIDBelongsToServer(m, localServer):
			localCount++
		default:
			return false
		}
	}

	return remoteCount == 1 && localCount == 1
}

// validFederatedChatReport checks the shape of a chat a peer reports in its
// catch-up delta. The delta is attacker-controlled input: without these checks
// a forged row created a "self" chat whose owner was a local user, and a group
// owned by a third server was silently re-owned by the reporting peer (a
// replica always names the reporter as its RemoteServer, so relays would go to
// the wrong server).
//
// The shape rules apply when the replica is created: that is where a forged
// chat enters the local graph. An update of a chat this server already knows
// carries the peer's authoritative membership correction, and its owner field
// is not read at all, so only the shape of the ids is checked there.
func validFederatedChatReport(chat *FederatedChatDTO, peer, localDomain string, creating bool) error {
	if !ids.ValidOpaqueID(chat.ID) {
		return fmt.Errorf("%w: chat id %q", ErrFederatedChatInvalid, chat.ID)
	}

	switch chat.Type {
	case chatTypePrivate, chatTypeGroup, chatTypeChannel:
	default:
		return fmt.Errorf("%w: chat %q type %q", ErrFederatedChatInvalid, chat.ID, chat.Type)
	}

	for _, memberID := range chat.Members {
		if !ids.ValidUserID(memberID) {
			return fmt.Errorf("%w: chat %q member %q", ErrFederatedChatInvalid, chat.ID, memberID)
		}
	}

	if chat.Type == chatTypeChannel {
		if chat.EncryptionMode != "" &&
			chat.EncryptionMode != ChannelModeServer &&
			chat.EncryptionMode != ChannelModeE2EE {

			return fmt.Errorf("%w: channel %q encryption mode %q", ErrFederatedChatInvalid, chat.ID, chat.EncryptionMode)
		}
		if chat.Username != "" && !validFederatedChannelUsername(chat.Username) {
			return fmt.Errorf("%w: channel %q handle %q", ErrFederatedChatInvalid, chat.ID, chat.Username)
		}
		if utf8.RuneCountInString(strings.TrimSpace(chat.Description)) > channelDescriptionMaxLen {
			return fmt.Errorf("%w: channel %q description too long", ErrFederatedChatInvalid, chat.ID)
		}
	}

	if !creating {
		return nil
	}

	switch chat.Type {
	case chatTypePrivate:
		// A private chat replica always has exactly one member on each side;
		// CreateFederatedChat enforces the same shape on the live path.
		if len(chat.Members) != 2 || !FederatedChatMembersValid(chat.Members, peer, localDomain) {
			return fmt.Errorf("%w: private chat %q members %v", ErrFederatedChatInvalid, chat.ID, chat.Members)
		}
	case chatTypeGroup:
		if chat.OwnerID == "" || !containsMember(chat.Members, chat.OwnerID) {
			return fmt.Errorf("%w: group %q owner %q is not a member", ErrFederatedChatInvalid, chat.ID, chat.OwnerID)
		}
		// The owner is on the reporting server or on this one (a local group
		// the peer still holds); a third server's group must come from that
		// server, or the replica would be owned by the wrong host.
		if !UserIDBelongsToServer(chat.OwnerID, peer) {
			return fmt.Errorf("%w: group %q owner %q is not on the reporting server", ErrFederatedChatInvalid, chat.ID, chat.OwnerID)
		}
	case chatTypeChannel:
		if chat.OwnerID == "" || !containsMember(chat.Members, chat.OwnerID) {
			return fmt.Errorf("%w: channel %q owner %q is not a member", ErrFederatedChatInvalid, chat.ID, chat.OwnerID)
		}
		if !UserIDBelongsToServer(chat.OwnerID, peer) {
			return fmt.Errorf("%w: channel %q owner %q is not on the reporting server", ErrFederatedChatInvalid, chat.ID, chat.OwnerID)
		}
	}

	return nil
}

// validFederatedChannelUsername accepts a local channel handle or a replica
// handle with the owner domain suffix.
func validFederatedChannelUsername(username string) bool {
	name, domain, remote := strings.Cut(username, "@")
	if !validHandle(name) {
		return false
	}
	if !remote {
		return true
	}

	return domain != "" && len(domain) <= 255 && !strings.ContainsAny(domain, "/\\ \t\r\n")
}

// validFileIDsForMembers filters fileIDs down to the files uploaded by one of
// the given members. A federated peer may only reference files that belong to
// the conversation: an id that leaked from another chat must not turn into a
// way to attach somebody else's upload to a federated message.
func (s *Service) validFileIDsForMembers(ctx context.Context, members, fileIDs []string) []string {
	owners := make(map[string]struct{}, len(members))
	for _, member := range members {
		owners[member] = struct{}{}
	}

	valid := make([]string, 0, len(fileIDs))

	for _, fid := range fileIDs {
		file, err := s.repos.Files.GetFile(ctx, fid)
		if err != nil {
			continue
		}

		if _, ok := owners[file.UploadedBy]; ok {
			valid = append(valid, fid)
		}
	}

	return valid
}

// CreateFederatedChat creates a chat on behalf of a remote server after
// validating membership constraints. Returns the enriched view, and true if it
// already existed (idempotent). When alreadyExists is true the view is zero.

func sameMemberSet(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	set := make(map[string]struct{}, len(left))
	for _, id := range left {
		set[id] = struct{}{}
	}
	for _, id := range right {
		if _, ok := set[id]; !ok {
			return false
		}
	}
	return true
}

//nolint:nestif,gocognit,gocyclo,cyclop // validation and idempotent update share one path.
func (s *Service) CreateFederatedChat(
	ctx context.Context,
	chatID string,
	members []string,
	remoteServer,
	localServer,
	botID string,
) (ChatView, bool, error) {

	if len(members) != federatedChatMembers {
		return ChatView{}, false, ErrFederatedChatMembers
	}

	if !ids.ValidOpaqueID(chatID) {
		return ChatView{}, false, ErrFederatedIDInvalid
	}
	for _, memberID := range members {
		if !ids.ValidUserID(memberID) {
			return ChatView{}, false, ErrFederatedMembersNotValid
		}
		if UserIDBelongsToServer(memberID, localServer) {
			user, err := s.repos.Users.GetUserByIDE(ctx, memberID)
			if err != nil {
				return ChatView{}, false, err
			}
			if user == nil {
				return ChatView{}, false, ErrFederatedMembersNotValid
			}
		}
	}

	if !FederatedChatMembersValid(members, remoteServer, localServer) {
		return ChatView{}, false, ErrFederatedMembersNotValid
	}
	if len(members) == 2 && s.IsBlockedBetween(ctx, members[0], members[1]) {
		return ChatView{}, false, ErrUserBlocked
	}
	mode, err := s.federatedBotChatMode(ctx, botID, localServer, members)
	if err != nil {
		return ChatView{}, false, err
	}

	existing, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return ChatView{}, false, err
	}
	if existing != nil {
		if existing.RemoteServer != remoteServer || existing.Type != callChatTypePrivate || !sameMemberSet(existing.Members, members) {
			return ChatView{}, false, ErrFederatedMembersNotValid
		}
		if botID != "" && (existing.BotID != botID || existing.BotEncryptionMode != mode) {
			if err := s.repos.Chats.SetChatBot(ctx, chatID, botID, mode); err != nil {
				return ChatView{}, false, err
			}
			for _, memberID := range members {
				if memberID == botID {
					continue
				}
				if err := s.repos.Bots.CreateBotChat(ctx, botID, memberID, chatID); err != nil {
					return ChatView{}, false, err
				}
			}
		}
		return ChatView{}, true, nil
	}

	chat := &model.Chat{
		ID:                chatID,
		Members:           members,
		CreatedAt:         time.Now().UTC(),
		RemoteServer:      remoteServer,
		BotID:             botID,
		BotEncryptionMode: mode,
	}

	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		return ChatView{}, false, err
	}
	if botID != "" {
		for _, memberID := range members {
			if memberID != botID {
				if err := s.repos.Bots.CreateBotChat(ctx, botID, memberID, chatID); err != nil {
					return ChatView{}, false, err
				}
			}
		}
	}

	// Realtime fan-out is part of this use case (pre-migration parity): every local
	// member must learn about the chat over SSE without waiting for a sync.
	enriched := s.EnrichChat(ctx, chat)
	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatCreated, Data: enriched})
	}

	return enriched, false, nil
}

// federatedBotChatMode checks that the bot the peer names may own the replica
// of the chat and returns its encryption mode. An empty botID is a chat
// between people.
func (s *Service) federatedBotChatMode(ctx context.Context, botID, localServer string, members []string) (string, error) {
	if botID == "" {
		return "", nil
	}
	if !UserIDBelongsToServer(botID, localServer) || !containsMember(members, botID) {
		return "", ErrFederatedMembersNotValid
	}
	bot, err := s.repos.Bots.GetBotE(ctx, botID)
	if err != nil {
		return "", err
	}
	if bot == nil || !bot.IsActive {
		return "", ErrBotNotActive
	}

	return bot.EncryptionMode, nil
}

// SearchFederatedUsers returns the public users matching query for a remote
// server, enforcing the minimum query length. Returns a non-nil slice.
func (s *Service) SearchFederatedUsers(ctx context.Context, query string) []model.PublicUser {
	return s.searchFederatedUsers(ctx, query)
}

// SearchFederatedUsersForPeer applies a per-peer budget to catalog searches
// so one peer cannot scrape the whole local user directory at wire speed.
func (s *Service) SearchFederatedUsersForPeer(ctx context.Context, peer, query string) []model.PublicUser {
	if peer == "" || !s.allowFederatedUserSearch(peer) {
		return []model.PublicUser{}
	}
	return s.searchFederatedUsers(ctx, query)
}

//nolint:dupl // small independent window limiter; sharing a helper is not worth coupling domains
func (s *Service) allowFederatedUserSearch(peer string) bool {
	const maxPerMinute = 120
	now := time.Now()
	cutoff := now.Add(-time.Minute)
	s.fedUserSearchMu.Lock()
	defer s.fedUserSearchMu.Unlock()
	if s.fedUserSearchRate == nil {
		s.fedUserSearchRate = make(map[string][]time.Time)
	}
	hits := s.fedUserSearchRate[peer]
	kept := hits[:0]
	for _, at := range hits {
		if at.After(cutoff) {
			kept = append(kept, at)
		}
	}
	if len(kept) >= maxPerMinute {
		s.fedUserSearchRate[peer] = kept
		return false
	}
	s.fedUserSearchRate[peer] = append(kept, now)
	return true
}

func (s *Service) searchFederatedUsers(ctx context.Context, query string) []model.PublicUser {
	if utf8.RuneCountInString(strings.TrimSpace(query)) < MinSearchRunes {
		return []model.PublicUser{}
	}

	users := s.repos.Users.SearchUsers(ctx, query, "")
	if users == nil {
		return []model.PublicUser{}
	}

	return users
}

// FederatedInboundMessage carries the decoded, validated fields of an inbound
// federated message request before persistence.
type FederatedInboundMessage struct {
	// Peer is the server that delivered this message. Empty for local
	// callers; transport/catch-up set it to the authenticated peer.
	Peer     string
	ID       string
	FromID   string
	FromNick string
	Text     string
	// CreatedAt is the source timestamp on the catch-up path; the live path
	// leaves it zero and the receiver stamps "now".
	CreatedAt time.Time
	ReplyToID string
	ThreadID  string
	// ThreadParentID is the message the thread was opened from. It is sent
	// with the live thread-message relay; the catch-up path falls back to the
	// deterministic thread id (the parent message id).
	ThreadParentID   string
	Location         *model.Location
	Encrypted        bool
	EncryptedPayload string
	Files            []model.FileInfo
	ReplyMarkup      *model.InlineKeyboardMarkup
	Mentions         []string
}

// sanitizeFederatedNick replaces control and bidi characters from a peer and
// bounds the length; an empty result falls back to a neutral label.
func sanitizeFederatedNick(nick string) string {
	var builder strings.Builder
	count := 0
	for _, r := range strings.TrimSpace(nick) {
		if forbiddenDisplayRune(r) {
			continue
		}
		if count >= maxFederatedNickRunes {
			break
		}
		builder.WriteRune(r)
		count++
	}
	out := strings.TrimSpace(builder.String())
	if out == "" {
		return "Unknown"
	}
	return out
}

func sanitizeFederatedDisplayText(text string) string {
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if forbiddenDisplayRune(r) {
			return -1
		}
		return r
	}, text))
}

func isEncryptedChannel(chat *model.Chat) bool {
	return chat != nil && chat.Type == chatTypeChannel && chat.EncryptionMode == ChannelModeE2EE
}

// SendFederatedMessage validates and persists an inbound federated message,
// enriching the reply snapshot, and fans out the new-message event. Returns
// the stored message for the transport response.
//
//nolint:gocyclo,cyclop,gocognit,funlen,maintidx,nestif // validation, reply, files and fan-out share one transaction boundary.
func (s *Service) SendFederatedMessage(
	ctx context.Context,
	chat *model.Chat,
	in *FederatedInboundMessage,
	maxLen int,
) (*model.Message, error) {

	if err := ValidateEncryptedPayload(in.Encrypted, in.EncryptedPayload); err != nil {
		return nil, err
	}

	sourceServer := chat.RemoteServer
	if in.Peer != "" {
		sourceServer = in.Peer
	}
	if !UserIDBelongsToServer(in.FromID, sourceServer) {
		// The authoritative owner may relay a message from another member
		// server; the author must still be a member of this group.
		if chat.RemoteServer != in.Peer ||
			s.isLocalUserID(in.FromID) {

			return nil, ErrFederatedFromNotRemote
		}
	}
	// Every path requires the author to be a member: a peer may write only
	// for its own users that take part in the conversation, not for an
	// arbitrary account it happens to host (in particular not for an
	// unrelated "admin" of the peer).
	if !containsMember(chat.Members, in.FromID) {
		return nil, ErrFederatedFromNotRemote
	}
	if !CanPost(chat, in.FromID) {
		return nil, ErrChannelReadOnly
	}
	if err := s.validateChannelMessagePayload(ctx, chat, in.Encrypted, in.EncryptedPayload); err != nil {
		return nil, err
	}

	if chat.BotID != "" {
		mode := chat.BotEncryptionMode
		bot, err := s.repos.Bots.GetBotE(ctx, chat.BotID)
		if err != nil {
			return nil, err
		}
		if bot != nil {
			mode = bot.EncryptionMode
		}
		if mode == EncryptionModeE2EE {
			if !in.Encrypted {
				return nil, ErrBotEncryptionRequired
			}
			if in.Location != nil {
				return nil, ErrBotMarkupInvalid
			}
		} else if in.Encrypted {
			return nil, ErrBotEncryptionForbidden
		}
	}

	if in.ID == "" {
		return nil, ErrFederatedIDRequired
	}

	// The id becomes a path segment of every later relay (edit, delete,
	// reaction), so a character that could split the segment is refused here
	// rather than trusted to the escaping on the way out.
	if !ids.ValidOpaqueID(in.ID) || (in.ThreadID != "" && !ids.ValidOpaqueID(in.ThreadID)) {
		return nil, ErrFederatedIDInvalid
	}

	in.Text = strings.TrimSpace(in.Text)
	// An empty text is fine when a location or a federated attachment is
	// attached.
	if in.Text == "" && in.Location == nil && len(in.Files) == 0 {
		return nil, ErrEmptyMessage
	}

	if utf8.RuneCountInString(in.Text) > maxLen {
		return nil, ErrMessageTooLong
	}

	// The peer chooses the nick; it is stored, fanned out over SSE and put
	// into the push title, so it is bounded and stripped of control/bidi
	// characters like a local display name.
	in.FromNick = sanitizeFederatedNick(in.FromNick)

	// A peer is bounded by the same attachment count as a local sender:
	// without it a 1 MiB body could carry thousands of file rows.
	if len(in.Files) > MaxMessageFiles {
		return nil, ErrTooManyFiles
	}

	if err := s.ensureNotBlocked(ctx, chat, in.FromID); err != nil {
		return nil, err
	}

	if in.Location != nil && !ValidCoords(in.Location.Lat, in.Location.Lng) {
		return nil, ErrInvalidCoordinates
	}
	if err := validateInlineKeyboard(in.ReplyMarkup); err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	createdAt := in.CreatedAt
	if createdAt.IsZero() || createdAt.After(now) {
		createdAt = now
	}

	msg := &model.Message{
		ID:               in.ID,
		ChatID:           chat.ID,
		ThreadID:         in.ThreadID,
		FromID:           in.FromID,
		FromNick:         in.FromNick,
		Text:             in.Text,
		Encrypted:        in.Encrypted,
		EncryptedPayload: in.EncryptedPayload,
		CreatedAt:        createdAt,
		Location:         in.Location,
		ReplyMarkup:      in.ReplyMarkup,
		Mentions:         sanitizeMentions(in.Mentions, chat.Members),
	}

	if in.ReplyToID != "" {
		if parent, err := s.repos.Messages.GetMessage(ctx, chat.ID, in.ReplyToID); err == nil {
			if parent.Kind == model.MessageKindGroupCall {
				return nil, store.ErrSystemMessageReadOnly
			}
			msg.ReplyTo = &model.ReplyToInfo{
				MessageID: in.ReplyToID,
				Text:      parent.Text,
				FromNick:  parent.FromNick,
				Files:     s.repos.Messages.GetMessageFilesForReply(ctx, parent.ID),
				Location:  parent.Location,
			}
		}
	}

	if in.ThreadID != "" {
		if err := s.ensureFederatedThread(ctx, chat, in.ThreadID, in.ThreadParentID, msg.CreatedAt); err != nil {
			return nil, err
		}
	}

	created, err := s.repos.Messages.AddRawMessageOnce(ctx, msg)
	if err != nil {
		return nil, err
	}
	//nolint:nestif // create-and-attach vs replay-repair share the loop.
	if len(in.Files) > 0 {
		fileIDs := make([]string, 0, len(in.Files))
		for idx := range in.Files {
			fileInfo := &in.Files[idx]
			if fileInfo.ID == "" {
				continue
			}
			sourceServer := chat.RemoteServer
			if fromServer := RemoteServerFromID(in.FromID); fromServer != "" {
				sourceServer = fromServer
			}
			err := s.repos.Files.CreateRemoteFile(ctx, &model.File{
				ID:           fileInfo.ID,
				Hash:         fileInfo.Hash,
				MimeType:     fileInfo.MimeType,
				Size:         fileInfo.Size,
				OriginalName: fileInfo.OriginalName,
				UploadedBy:   in.FromID,
				RemoteServer: sourceServer,
			})
			if errors.Is(err, store.ErrFileConflict) {
				// The id already belongs to a file of this server. Only the
				// author's own upload may be reused: another member's file must
				// not be revived by attaching it to a new message.
				existing, getErr := s.repos.Files.GetFile(ctx, fileInfo.ID)
				if getErr != nil || existing.UploadedBy != in.FromID {
					continue
				}
			} else if err != nil {
				return nil, err
			}
			fileIDs = append(fileIDs, fileInfo.ID)
		}
		if created {
			if err := s.repos.Messages.SetMessageFiles(ctx, msg.ID, fileIDs); err != nil {
				return nil, err
			}
		} else if err := s.repos.Messages.AddMessageFiles(ctx, msg.ID, fileIDs); err != nil {
			// A replay may repair missing attachments, but must never replace
			// the list already stored for the message.
			return nil, err
		}
		files, err := s.repos.Messages.GetMessageFiles(ctx, msg.ID)
		if err != nil {
			log().Warn("failed to load federated message files", "err", err)
		}
		msg.Files = files
	}

	if in.ReplyMarkup != nil && created {
		if err := s.repos.Messages.SetMessageReplyMarkup(ctx, msg.ID, in.ReplyMarkup); err != nil {
			return nil, err
		}
		msg.ReplyMarkup = in.ReplyMarkup
	}

	// A message (new or replayed) brings a chat back to a member who hid it.
	if err := s.repos.Chats.ClearChatDeletesForChat(ctx, chat.ID); err != nil {
		log().Warn("failed to unhide chat after a federated message", "chat", chat.ID, "err", err)
	}

	if !created {
		// The row already existed, but its files may not have been attached by
		// an earlier interrupted attempt. Everything above is idempotent; only
		// the fan-out below must be skipped. Return msg so repaired Files are
		// included.
		return msg, nil
	}

	if msg.ThreadID != "" {
		for _, memberID := range chat.Members {
			masked := maskChannelMessageForViewer(chat, memberID, msg)
			eventData := map[string]any{keyThreadID: msg.ThreadID, keyMessage: masked}
			s.sendEvent(memberID, sse.Event{Event: eventThreadMessageNew, Data: eventData})
		}
	} else {
		for _, memberID := range chat.Members {
			s.sendEvent(memberID, sse.Event{
				Event: eventNewMessage,
				Data:  maskChannelMessageForViewer(chat, memberID, msg),
			})
		}
	}
	if msg.ThreadID == "" {
		s.forwardFederatedGroupMessage(ctx, chat, in)
		if chat.BotID != "" {
			s.AppendBotMessageUpdate(ctx, chat.ID, msg)
		}
	}

	s.SendPushForMessageToMembers(ctx, chat, msg, msg.ThreadID, in.FromID)

	return msg, nil
}

// EditFederatedMessage validates and applies an inbound federated edit, fans
// out the update event, and returns the updated message view for the response.
func (s *Service) EditFederatedMessage(
	ctx context.Context,
	chat *model.Chat,
	messageID,
	threadID string,
	editReq *DecodedEditRequest,
	editTTL int,
) (*model.Message, error) {

	stored, err := s.repos.Messages.GetMessage(ctx, chat.ID, messageID)
	if err != nil {
		return nil, ErrMessageNotFound
	}

	if !s.federatedAuthorAllowed(chat, stored.FromID) {
		return nil, ErrFederatedAuthorNotRemote
	}
	if !CanPost(chat, stored.FromID) {
		return nil, ErrChannelReadOnly
	}
	if err := s.ensureNotBlocked(ctx, chat, stored.FromID); err != nil {
		return nil, err
	}

	if editTTL < 0 {
		return nil, ErrEditingNotAllowed
	}

	if editTTL > 0 && time.Since(stored.CreatedAt) > time.Duration(editTTL)*time.Second {
		return nil, ErrEditWindowExpired
	}

	now := time.Now().UTC()

	return s.applyFederatedEditAt(ctx, chat, messageID, threadID, editReq, &stored, now, now)
}

// applyFederatedEditAt stores a federated edit. editedAt is the instant the
// source server recorded (it orders edits against stale replays), updatedAt is
// the instant this server applies the change (it has to stay ahead of the
// cursors of the local clients, or the correction is never downloaded).
func (s *Service) applyFederatedEditAt(
	ctx context.Context,
	chat *model.Chat,
	messageID, threadID string,
	editReq *DecodedEditRequest,
	stored *model.Message,
	editedAt, updatedAt time.Time,
) (*model.Message, error) {

	edit, err := ParseEditPayload(editReq, stored.Encrypted, stored.EncryptedPayload)
	if err != nil {
		return nil, err
	}
	if err := s.validateChannelMessagePayload(ctx, chat, edit.Encrypted, edit.EncryptedPayload); err != nil {
		return nil, err
	}

	if err := s.repos.Messages.EditRawMessageAt(
		ctx, chat.ID, messageID, edit.Text, editedAt, updatedAt,
		edit.Location, edit.ClearLocation, edit.EncryptedPtr, edit.EncryptedPayloadPtr,
	); err != nil {
		return nil, err
	}

	if edit.SetReplyMarkup {
		if err := s.repos.Messages.SetMessageReplyMarkup(ctx, messageID, edit.ReplyMarkup); err != nil {
			return nil, err
		}
	}

	if edit.SetMentions {
		mentions := sanitizeMentions(edit.Mentions, chat.Members)
		if err := s.repos.Messages.SetMessageMentions(ctx, messageID, mentions); err != nil {
			return nil, err
		}
	}

	if edit.FileIDs != nil {
		// Note: fileHashes (plaintext hash → file ID resolution) is not
		// supported for federated edits. Remote servers send explicit fileIDs
		// via ValidFileIDs. This is intentional: federation trust boundaries
		// require explicit file references, not hash-based dedup.
		// A non-nil (possibly empty) list replaces the attachments, so an
		// empty list clears them.
		validIDs := s.validFileIDsForMembers(ctx, chat.Members, edit.FileIDs)

		if err := s.repos.Messages.SetMessageFiles(ctx, messageID, validIDs); err != nil {
			log().Info("federated edit: failed to set message files", "err", err)
		}
	}

	// Re-read the row so the response carries the full state (reply context,
	// files, thread, location) instead of a hand-built subset that the client
	// would merge over its cached message.
	updated, gerr := s.repos.Messages.GetMessage(ctx, chat.ID, messageID)
	if gerr != nil {
		return nil, gerr
	}

	files, _ := s.repos.Messages.GetMessageFiles(ctx, messageID) //nolint:errcheck // best-effort: failure is not actionable
	updated.Files = files

	if threadID != "" {
		for _, memberID := range chat.Members {
			masked := maskChannelMessageForViewer(chat, memberID, &updated)
			eventData := map[string]any{
				keyThreadID: threadID,
				keyMessage:  masked,
			}
			s.sendEvent(memberID, sse.Event{Event: eventThreadMessageUpd, Data: eventData})
		}
	} else {
		for _, memberID := range chat.Members {
			s.sendEvent(memberID, sse.Event{
				Event: eventMessageUpdated,
				Data:  maskChannelMessageForViewer(chat, memberID, &updated),
			})
		}
	}

	s.forwardFederatedEdit(ctx, chat, messageID, threadID, stored.FromID, edit)
	return &updated, nil
}

func (s *Service) forwardFederatedEdit(
	ctx context.Context,
	chat *model.Chat,
	messageID, threadID, fromID string,
	edit *EditPayload,
) {

	if !s.canRelayFrom(chat) {
		return
	}

	body := map[string]any{
		keyText: edit.Text, keyEncrypted: edit.Encrypted,
		keyEncryptedPayload: edit.EncryptedPayload,
		keyLocation:         edit.RawLocation, "clearLocation": edit.ClearLocation,
		"fileIDs": edit.FileIDs,
	}
	if edit.SetMentions {
		body["mentions"] = edit.Mentions
	}
	for _, domain := range s.RelayDomains(chat, s.remoteServerFromID(fromID)) {
		s.queueFederation(ctx, domain, "PATCH", federation.MessagePath(chat.ID, threadID, messageID), body)
	}
}

// DeleteFederatedMessage validates and applies an inbound federated deletion,
// fans out the tombstone, and returns the chat/message IDs for the response.
func (s *Service) DeleteFederatedMessage(
	ctx context.Context,
	chat *model.Chat,
	messageID string,
	deleteTTL int,
) error {

	stored, err := s.repos.Messages.GetMessage(ctx, chat.ID, messageID)
	if err != nil {
		return ErrMessageNotFound
	}

	if !s.federatedAuthorAllowed(chat, stored.FromID) {
		return ErrFederatedAuthorNotRemote
	}

	if deleteTTL < 0 {
		return ErrDeletingNotAllowed
	}

	if deleteTTL > 0 && time.Since(stored.CreatedAt) > time.Duration(deleteTTL)*time.Second {
		return ErrDeleteWindowExpired
	}

	if err := s.repos.Messages.DeleteRawMessage(ctx, chat.ID, messageID); err != nil {
		return err
	}

	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventMessageDeleted, Data: map[string]string{keyChatID: chat.ID, keyMessageID: messageID}})
	}

	if s.canRelayFrom(chat) {
		path := federation.MessagePath(chat.ID, "", messageID)
		for _, domain := range s.RelayDomains(chat, s.remoteServerFromID(stored.FromID)) {
			s.queueFederation(ctx, domain, "DELETE", path, nil)
		}
	}

	return nil
}

// HandleFederatedTyping fans out an inbound typing indicator to every chat
// member except the originating user.
func (s *Service) HandleFederatedTyping(
	ctx context.Context,
	chat *model.Chat,
	userID,
	nick string,
	active bool,
) {

	if s.ensureNotBlocked(ctx, chat, userID) != nil || !CanPost(chat, userID) || isEncryptedChannel(chat) {
		return
	}
	if !s.allowTypingEvent(chat.ID, userID) {
		return
	}
	nick = sanitizeFederatedNick(nick)
	s.broadcastTyping(chat, userID, nick, active)
	if !s.canRelayFrom(chat) {
		return
	}

	body := map[string]any{"userId": userID, keyNick: nick, "active": active}
	for _, domain := range s.RelayDomains(chat, s.remoteServerFromID(userID)) {
		s.queueFederation(ctx, domain, "POST", federation.Path("chats", chat.ID, "typing"), body)
	}
}

// SyncFederatedResponse is the shape of the federation catchup response.
type SyncFederatedResponse struct {
	ServerNow         time.Time                `json:"serverNow"`
	Chats             []FederatedChatDTO       `json:"chats"`
	Messages          []model.Message          `json:"messages"`
	ThreadMessages    []model.Message          `json:"threadMessages"`
	DeletedMessages   []model.DeletedMessage   `json:"deletedMessages"`
	Reactions         []model.MessageReaction  `json:"reactions"`
	ReactionDeletions []model.ReactionDeletion `json:"reactionDeletions"`
	Edits             []FederatedEditDTO       `json:"edits"`
	// NextSince continues the delta, same contract as SyncResponse.
	NextSince   string `json:"nextSince,omitempty"`
	NextSinceID string `json:"nextSinceId,omitempty"`
}

// FederatedEditDTO carries one edit of a message a peer authored. The
// catch-up replays it when the live PATCH never arrived (the outbox gave up,
// or the peer was unreachable for too long), so a correction cannot be lost
// with the queue.
type FederatedEditDTO struct {
	ChatID           string                      `json:"chatId"`
	MessageID        string                      `json:"messageId"`
	ThreadID         string                      `json:"threadId,omitempty"`
	Text             string                      `json:"text"`
	FileIDs          []string                    `json:"fileIDs,omitempty"`
	Location         *model.Location             `json:"location,omitempty"`
	ReplyMarkup      *model.InlineKeyboardMarkup `json:"replyMarkup,omitempty"`
	Mentions         *[]string                   `json:"mentions,omitempty"`
	Encrypted        bool                        `json:"encrypted"`
	EncryptedPayload string                      `json:"encryptedPayload"`
	// EditedAt is the source instant. The receiver keeps it on the row and
	// drops a replay that is not newer than the edit already applied.
	EditedAt time.Time `json:"editedAt"`
}

// FederatedChatDTO describes a chat that a peer shares with this server. The
// peer is authoritative for it, so a server that missed the creation of the
// chat can rebuild it from the catch-up response.
type FederatedChatDTO struct {
	ID                string         `json:"id"`
	Type              string         `json:"type"`
	Name              string         `json:"name"`
	OwnerID           string         `json:"ownerId"`
	Members           []string       `json:"members"`
	BotID             string         `json:"botId,omitempty"`
	BotEncryptionMode string         `json:"botEncryptionMode,omitempty"`
	Description       string         `json:"description,omitempty"`
	EncryptionMode    string         `json:"encryptionMode,omitempty"`
	Username          string         `json:"username,omitempty"`
	CreatedAt         time.Time      `json:"createdAt"`
	ActiveGroupCall   *GroupCallView `json:"activeGroupCall,omitempty"`
}

// SyncFederated returns the messages and deleted messages changed since the
// given timestamp for all chats shared with the remote server.
func (s *Service) SyncFederated(
	ctx context.Context,
	serverDomain string,
	since time.Time,
	sinceID string,
	limit int,
) (SyncFederatedResponse, error) {

	fedChatIDs, err := s.repos.Chats.GetFederatedChatIDs(ctx, serverDomain)
	if err != nil {
		return SyncFederatedResponse{}, err
	}

	// Like the client sync, snapshot the cursor before any read: a row
	// committed during this request must stay ahead of the saved cursor.
	serverNow := time.Now().UTC()

	msgPage, err := s.repos.Messages.MessagesChangedSince(ctx, fedChatIDs, since, sinceID, limit)
	if err != nil {
		return SyncFederatedResponse{}, err
	}
	threadPage, err := s.repos.Threads.ThreadMessagesChangedSince(ctx, fedChatIDs, since, sinceID, limit)
	if err != nil {
		return SyncFederatedResponse{}, err
	}
	deletedPage, err := s.repos.Messages.DeletedMessagesSince(ctx, fedChatIDs, since, sinceID, limit)
	if err != nil {
		return SyncFederatedResponse{}, err
	}
	reactionPage, err := s.repos.Reactions.ReactionsChangedSince(ctx, fedChatIDs, since, sinceID, limit)
	if err != nil {
		return SyncFederatedResponse{}, err
	}
	reactionDeletionPage, err := s.repos.Reactions.ReactionDeletionsSince(ctx, fedChatIDs, since, sinceID, limit)
	if err != nil {
		return SyncFederatedResponse{}, err
	}
	editPage, err := s.repos.Messages.EditedMessagesSince(ctx, fedChatIDs, since, sinceID, limit)
	if err != nil {
		return SyncFederatedResponse{}, err
	}

	msgs := msgPage.Rows
	if msgs == nil {
		msgs = []model.Message{}
	}

	threadMsgs := threadPage.Rows
	if threadMsgs == nil {
		threadMsgs = []model.Message{}
	}

	deleted := deletedPage.Rows
	if deleted == nil {
		deleted = []model.DeletedMessage{}
	}

	reactions := reactionPage.Rows
	if reactions == nil {
		reactions = []model.MessageReaction{}
	}

	reactionDeletions := reactionDeletionPage.Rows
	if reactionDeletions == nil {
		reactionDeletions = []model.ReactionDeletion{}
	}

	edits := make([]FederatedEditDTO, 0, len(editPage.Rows))
	for i := range editPage.Rows {
		msg := &editPage.Rows[i]
		fileIDs := make([]string, 0, len(msg.Files))
		for _, file := range msg.Files {
			fileIDs = append(fileIDs, file.ID)
		}

		edits = append(edits, FederatedEditDTO{
			ChatID:           msg.ChatID,
			MessageID:        msg.ID,
			ThreadID:         msg.ThreadID,
			Text:             msg.Text,
			FileIDs:          fileIDs,
			Location:         msg.Location,
			ReplyMarkup:      msg.ReplyMarkup,
			Mentions:         mentionsPointer(msg.Mentions),
			Encrypted:        msg.Encrypted,
			EncryptedPayload: msg.EncryptedPayload,
			EditedAt:         *msg.EditedAt,
		})
	}

	nextSince, nextSinceID := nextSyncCursor(
		cursorPage{msgPage.NextSince, msgPage.NextID, msgPage.HasMore},
		cursorPage{threadPage.NextSince, threadPage.NextID, threadPage.HasMore},
		cursorPage{deletedPage.NextSince, deletedPage.NextID, deletedPage.HasMore},
		cursorPage{reactionPage.NextSince, reactionPage.NextID, reactionPage.HasMore},
		cursorPage{reactionDeletionPage.NextSince, reactionDeletionPage.NextID, reactionDeletionPage.HasMore},
		cursorPage{editPage.NextSince, editPage.NextID, editPage.HasMore},
	)

	chats, err := s.federatedChats(ctx, fedChatIDs)
	if err != nil {
		return SyncFederatedResponse{}, err
	}

	return SyncFederatedResponse{
		ServerNow:         serverNow,
		Chats:             chats,
		Messages:          msgs,
		ThreadMessages:    threadMsgs,
		DeletedMessages:   deleted,
		Reactions:         reactions,
		ReactionDeletions: reactionDeletions,
		Edits:             edits,
		NextSince:         nextSince,
		NextSinceID:       nextSinceID,
	}, nil
}

// federatedChats describes the chats a peer shares with this server.
func (s *Service) federatedChats(ctx context.Context, chatIDs []string) ([]FederatedChatDTO, error) {
	if len(chatIDs) == 0 {
		return []FederatedChatDTO{}, nil
	}

	chats, err := s.repos.Chats.GetChatsByIDs(ctx, chatIDs)
	if err != nil {
		return nil, err
	}

	out := make([]FederatedChatDTO, 0, len(chats))

	// Only owned group chats advertise a call, and only they need the call
	// query: a replica's cached row is the owner's state seen through
	// catch-up, and echoing it back would let a stale cache overwrite the
	// owner's live call.
	ownedIDs := make([]string, 0, len(chats))
	for idx := range chats {
		if chats[idx].RemoteServer == "" && chats[idx].Type == chatTypeGroup {
			ownedIDs = append(ownedIDs, chats[idx].ID)
		}
	}

	var activeCalls map[string]*model.GroupCall
	if len(ownedIDs) > 0 {
		activeCalls, err = s.repos.GroupCalls.ActiveGroupCallsByChats(ctx, ownedIDs)
		if err != nil {
			return nil, err
		}
	}

	for idx := range chats {
		dto := FederatedChatDTO{
			ID:                chats[idx].ID,
			Type:              chats[idx].Type,
			Name:              chats[idx].Name,
			OwnerID:           chats[idx].OwnerID,
			Members:           chats[idx].Members,
			BotID:             chats[idx].BotID,
			BotEncryptionMode: chats[idx].BotEncryptionMode,
			Description:       chats[idx].Description,
			EncryptionMode:    chats[idx].EncryptionMode,
			Username:          chats[idx].Username,
			CreatedAt:         chats[idx].CreatedAt,
		}
		if chats[idx].RemoteServer == "" && chats[idx].Type == chatTypeGroup {
			if call, ok := activeCalls[chats[idx].ID]; ok {
				view := groupCallView(call)
				dto.ActiveGroupCall = &view
			}
		}
		out = append(out, dto)
	}

	return out, nil
}

// RenameFederatedGroup applies an owner rename to a local replica.
func (s *Service) RenameFederatedGroup(ctx context.Context, chatID, name string) (ChatView, error) {
	name = strings.TrimSpace(name)
	// The limit is in runes, like the local path: counting bytes rejected a
	// 35-letter Cyrillic name the owner had just accepted locally.
	if name == "" || utf8.RuneCountInString(name) > groupNameMaxLen {
		return ChatView{}, ErrGroupNameInvalid
	}
	updated, err := s.repos.Chats.UpdateChatName(ctx, chatID, name)
	if err != nil {
		return ChatView{}, err
	}
	view := s.EnrichChat(ctx, updated)
	for _, memberID := range updated.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatUpdated, Data: view})
	}
	return view, nil
}

// DeleteFederatedGroup removes a local replica without federating back.
func (s *Service) DeleteFederatedGroup(ctx context.Context, chat *model.Chat) error {
	// The owner is authoritative for the chat, so the replica and all of its
	// call state disappear together. Calls go first: a call row without its
	// chat is the expected orphan shape and reconcile removes it anyway.
	//
	// This is deliberately two statements, not one transaction. A crash
	// between them leaves a chat whose calls are gone; that is safe for a
	// replica because the owner has no active call to sync and the chat
	// itself is about to be deleted. Folding this into DeleteChat's
	// transaction would restructure the local deletion path for no replica
	// benefit.
	if err := s.repos.GroupCalls.DeleteGroupCallsByChat(ctx, chat.ID); err != nil {
		return err
	}
	if err := s.repos.Chats.DeleteChat(ctx, chat.ID); err != nil {
		return err
	}
	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatDeleted, Data: map[string]string{keyChatID: chat.ID}})
	}
	return nil
}

// CreateFederatedGroup stores the owner-server replica of a group on a
// participant's server. The owner is authoritative; this server only keeps the
// members it needs to deliver events and accepts the owner's chat id.
//
//nolint:gocyclo,cyclop // member validation, idempotent update and event fan-out share one path
func (s *Service) CreateFederatedGroup(
	ctx context.Context,
	chatID, name, ownerID string,
	members []string,
	ownerServer, localServer string,
) (ChatView, bool, error) {

	if chatID == "" || name == "" || ownerID == "" || len(members) == 0 {
		return ChatView{}, false, ErrFederatedMembersNotValid
	}

	if !ids.ValidOpaqueID(chatID) {
		return ChatView{}, false, ErrFederatedIDInvalid
	}
	if len(members) > MaxGroupMembers {
		return ChatView{}, false, ErrTooManyMembers
	}

	name = sanitizeFederatedDisplayText(name)
	// The peer chooses the name; bound it like a local group name so it cannot
	// bloat every chat list it lands in.
	if name == "" || utf8.RuneCountInString(name) > groupNameMaxLen {
		return ChatView{}, false, ErrGroupNameInvalid
	}
	if !ids.ValidUserID(ownerID) || !UserIDBelongsToServer(ownerID, ownerServer) {
		return ChatView{}, false, ErrFederatedMembersNotValid
	}
	local := false
	seenMembers := make(map[string]struct{}, len(members))
	for _, memberID := range members {
		if !ids.ValidUserID(memberID) {
			return ChatView{}, false, ErrFederatedMembersNotValid
		}
		if _, dup := seenMembers[memberID]; dup {
			continue
		}
		seenMembers[memberID] = struct{}{}
		if UserIDBelongsToServer(memberID, localServer) {
			local = true
			// A local member must be a real account: a ghost id would create
			// a chat nobody can leave or open, and would leave a phantom row
			// in every member list.
			user, err := s.repos.Users.GetUserByIDE(ctx, memberID)
			if err != nil {
				return ChatView{}, false, err
			}
			if user == nil {
				return ChatView{}, false, ErrFederatedMembersNotValid
			}
		}
	}
	if !local {
		return ChatView{}, false, ErrFederatedMembersNotValid
	}
	existing, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return ChatView{}, false, err
	}
	if existing != nil {
		if existing.RemoteServer != ownerServer || existing.OwnerID != ownerID {
			return ChatView{}, false, ErrFederatedMembersNotValid
		}
		for _, memberID := range members {
			if err := s.repos.Chats.AddChatMember(ctx, chatID, memberID, 0); err != nil {
				return ChatView{}, false, err
			}
		}
		enriched := s.EnrichChat(ctx, existing)
		for _, memberID := range members {
			s.sendEvent(memberID, sse.Event{Event: eventChatMemberAdded, Data: map[string]any{
				keyChatID: chatID,
				keyUserID: memberID,
				keyChat:   enriched,
			}})
		}
		return ChatView{}, true, nil
	}

	chat := &model.Chat{
		ID:           chatID,
		Type:         chatTypeGroup,
		Name:         name,
		OwnerID:      ownerID,
		Members:      members,
		CreatedAt:    time.Now().UTC(),
		RemoteServer: ownerServer,
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		return ChatView{}, false, err
	}
	enriched := s.EnrichChat(ctx, chat)
	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatCreated, Data: enriched})
	}
	return enriched, false, nil
}

// forwardFederatedGroupMessage relays a message accepted on the owner server
// to the other participant servers. The sender server is skipped: it already
// has the message.
func (s *Service) forwardFederatedGroupMessage(ctx context.Context, chat *model.Chat, in *FederatedInboundMessage) {
	if s.fed == nil || s.cfg == nil || chat.RemoteServer != "" {
		return
	}

	body := map[string]any{
		"id":                in.ID,
		"fromId":            in.FromID,
		"fromNick":          in.FromNick,
		keyText:             in.Text,
		"replyToId":         in.ReplyToID,
		keyLocation:         in.Location,
		keyEncrypted:        in.Encrypted,
		keyEncryptedPayload: in.EncryptedPayload,
		keyFiles:            in.Files,
		keyReplyMarkup:      in.ReplyMarkup,
		"mentions":          in.Mentions,
	}
	if in.ThreadID != "" {
		body["threadId"] = in.ThreadID
		body["threadParentId"] = in.ThreadParentID
	}
	path := federation.ChatMessagesPath(chat.ID, in.ThreadID)

	// The relay must survive a slow or briefly unavailable peer: the outbox
	// retries it instead of dropping the message after the incoming request's
	// context is cancelled.
	for _, domain := range s.RelayDomains(chat, s.remoteServerFromID(in.FromID)) {
		s.queueFederation(ctx, domain, "POST", path, body)
	}
}

func mentionsPointer(mentions []string) *[]string {
	if mentions == nil {
		mentions = []string{}
	}
	return &mentions
}

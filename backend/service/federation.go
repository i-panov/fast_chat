package service

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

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

	return userID[idx+1:] == serverDomain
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
		file, err := s.store.GetFile(ctx, fid)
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

//nolint:gocognit,nestif // validation and idempotent update share one path.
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

	if !FederatedChatMembersValid(members, remoteServer, localServer) {
		return ChatView{}, false, ErrFederatedMembersNotValid
	}
	mode := ""
	if botID != "" {
		if !UserIDBelongsToServer(botID, localServer) || !containsMember(members, botID) {
			return ChatView{}, false, ErrFederatedMembersNotValid
		}
		bot, ok := s.store.GetBot(ctx, botID)
		if !ok || !bot.IsActive {
			return ChatView{}, false, ErrBotNotActive
		}
		mode = bot.EncryptionMode
	}

	if existing, ok := s.store.GetChat(ctx, chatID); ok {
		if existing.RemoteServer != remoteServer || existing.Type != callChatTypePrivate || !sameMemberSet(existing.Members, members) {
			return ChatView{}, false, ErrFederatedMembersNotValid
		}
		if botID != "" && (existing.BotID != botID || existing.BotEncryptionMode != mode) {
			if err := s.store.SetChatBot(ctx, chatID, botID, mode); err != nil {
				return ChatView{}, false, err
			}
			for _, memberID := range members {
				if memberID == botID {
					continue
				}
				if err := s.store.CreateBotChat(ctx, botID, memberID, chatID); err != nil {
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

	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		return ChatView{}, false, err
	}
	if botID != "" {
		for _, memberID := range members {
			if memberID != botID {
				if err := s.store.CreateBotChat(ctx, botID, memberID, chatID); err != nil {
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

// SearchFederatedUsers returns the public users matching query for a remote
// server, enforcing the minimum query length. Returns a non-nil slice.
func (s *Service) SearchFederatedUsers(ctx context.Context, query string) []model.PublicUser {
	if utf8.RuneCountInString(strings.TrimSpace(query)) < MinSearchRunes {
		return []model.PublicUser{}
	}

	users := s.store.SearchUsers(ctx, query, "")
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
}

// SendFederatedMessage validates and persists an inbound federated message,
// enriching the reply snapshot, and fans out the new-message event. Returns
// the stored message for the transport response.
//
//nolint:gocyclo,cyclop,gocognit,funlen,maintidx // validation, reply, files and fan-out share one transaction boundary.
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

	if chat.BotID != "" {
		mode := chat.BotEncryptionMode
		if bot, ok := s.store.GetBot(ctx, chat.BotID); ok {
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
	// into the push title, so it is bounded like a local display name.
	if utf8.RuneCountInString(in.FromNick) > maxFederatedNickRunes {
		in.FromNick = string([]rune(in.FromNick)[:maxFederatedNickRunes])
	}

	// A peer is bounded by the same attachment count as a local sender:
	// without it a 1 MiB body could carry thousands of file rows.
	if len(in.Files) > MaxMessageFiles {
		return nil, ErrTooManyFiles
	}

	for _, memberID := range chat.Members {
		if s.IsBlockedBetween(ctx, memberID, in.FromID) {
			return nil, ErrUserBlocked
		}
	}

	if in.Location != nil && !ValidCoords(in.Location.Lat, in.Location.Lng) {
		return nil, ErrInvalidCoordinates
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
	}

	if in.ReplyToID != "" {
		if parent, err := s.store.GetMessage(ctx, chat.ID, in.ReplyToID); err == nil {
			msg.ReplyTo = &model.ReplyToInfo{
				MessageID: in.ReplyToID,
				Text:      parent.Text,
				FromNick:  parent.FromNick,
				Files:     s.store.GetMessageFilesForReply(ctx, parent.ID),
				Location:  parent.Location,
			}
		}
	}

	if in.ThreadID != "" {
		if err := s.ensureFederatedThread(ctx, chat, in.ThreadID, in.ThreadParentID, msg.CreatedAt); err != nil {
			return nil, err
		}
	}

	created, err := s.store.AddRawMessageOnce(ctx, msg)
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
			err := s.store.CreateRemoteFile(ctx, &model.File{
				ID:           fileInfo.ID,
				Hash:         fileInfo.Hash,
				MimeType:     fileInfo.MimeType,
				Size:         fileInfo.Size,
				OriginalName: fileInfo.OriginalName,
				UploadedBy:   in.FromID,
				RemoteServer: sourceServer,
			})
			if errors.Is(err, store.ErrFileConflict) {
				// The id already belongs to a file of this server. Attaching it
				// to the peer's message would hand its bytes to every member, so
				// only an upload of a chat member may be reused here.
				existing, getErr := s.store.GetFile(ctx, fileInfo.ID)
				if getErr != nil || !containsMember(chat.Members, existing.UploadedBy) {
					continue
				}
			} else if err != nil {
				return nil, err
			}
			fileIDs = append(fileIDs, fileInfo.ID)
		}
		if created {
			if err := s.store.SetMessageFiles(ctx, msg.ID, fileIDs); err != nil {
				return nil, err
			}
		} else if err := s.store.AddMessageFiles(ctx, msg.ID, fileIDs); err != nil {
			// A replay may repair missing attachments, but must never replace
			// the list already stored for the message.
			return nil, err
		}
		files, err := s.store.GetMessageFiles(ctx, msg.ID)
		if err != nil {
			log().Warn("failed to load federated message files", "err", err)
		}
		msg.Files = files
	}

	// A message (new or replayed) brings a chat back to a member who hid it.
	if err := s.store.ClearChatDeletesForChat(ctx, chat.ID); err != nil {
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
		eventData := map[string]any{keyThreadID: msg.ThreadID, keyMessage: msg}
		for _, memberID := range chat.Members {
			s.sendEvent(memberID, sse.Event{Event: eventThreadMessageNew, Data: eventData})
		}
	} else {
		for _, memberID := range chat.Members {
			s.sendEvent(memberID, sse.Event{Event: eventNewMessage, Data: msg})
		}
	}
	if msg.ThreadID == "" {
		s.forwardFederatedGroupMessage(ctx, chat, in)
		if chat.BotID != "" {
			s.AppendBotMessageUpdate(ctx, chat.ID, msg)
			if in.FromID == chat.BotID {
				for _, memberID := range chat.Members {
					if UserIDBelongsToServer(memberID, s.cfg.Server.Domain) {
						s.SendPushForMessage(ctx, chat, msg, "", memberID)
					}
				}
			}
		}
	}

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

	stored, err := s.store.GetMessage(ctx, chat.ID, messageID)
	if err != nil {
		return nil, ErrMessageNotFound
	}

	if !s.federatedAuthorAllowed(chat, stored.FromID) {
		return nil, ErrFederatedAuthorNotRemote
	}

	if editTTL < 0 {
		return nil, ErrEditingNotAllowed
	}

	if editTTL > 0 && time.Since(stored.CreatedAt) > time.Duration(editTTL)*time.Second {
		return nil, ErrEditWindowExpired
	}

	edit, err := ParseEditPayload(editReq, stored.Encrypted, stored.EncryptedPayload)
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()

	if err := s.store.EditRawMessage(
		ctx, chat.ID, messageID, edit.Text, now,
		edit.Location, edit.ClearLocation, edit.EncryptedPtr, edit.EncryptedPayloadPtr,
	); err != nil {
		return nil, err
	}

	if edit.FileIDs != nil {
		// Note: fileHashes (plaintext hash → file ID resolution) is not
		// supported for federated edits. Remote servers send explicit fileIDs
		// via ValidFileIDs. This is intentional: federation trust boundaries
		// require explicit file references, not hash-based dedup.
		// A non-nil (possibly empty) list replaces the attachments, so an
		// empty list clears them.
		validIDs := s.validFileIDsForMembers(ctx, chat.Members, edit.FileIDs)

		if err := s.store.SetMessageFiles(ctx, messageID, validIDs); err != nil {
			log().Info("federated edit: failed to set message files", "err", err)
		}
	}

	// Re-read the row so the response carries the full state (reply context,
	// files, thread, location) instead of a hand-built subset that the client
	// would merge over its cached message.
	updated, gerr := s.store.GetMessage(ctx, chat.ID, messageID)
	if gerr != nil {
		return nil, gerr
	}

	files, _ := s.store.GetMessageFiles(ctx, messageID) //nolint:errcheck // best-effort: failure is not actionable
	updated.Files = files

	if threadID != "" {
		eventData := map[string]any{
			keyThreadID: threadID,
			keyMessage:  &updated,
		}

		for _, memberID := range chat.Members {
			s.sendEvent(memberID, sse.Event{Event: eventThreadMessageUpd, Data: eventData})
		}
	} else {
		for _, memberID := range chat.Members {
			s.sendEvent(memberID, sse.Event{Event: eventMessageUpdated, Data: &updated})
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

	if s.fed == nil || s.cfg == nil || (chat.RemoteServer != "" && !chat.LocalChat) {
		return
	}
	senderDomain := RemoteServerFromID(fromID)
	seen := make(map[string]struct{})
	for _, memberID := range chat.Members {
		domain := s.remoteServerFromID(memberID)
		if domain == "" || domain == s.cfg.Server.Domain || domain == senderDomain {
			continue
		}
		if _, ok := seen[domain]; ok {
			continue
		}
		seen[domain] = struct{}{}
		body := map[string]any{
			keyText: edit.Text, keyEncrypted: edit.Encrypted,
			keyEncryptedPayload: edit.EncryptedPayload,
			keyLocation:         edit.RawLocation, "clearLocation": edit.ClearLocation,
			"fileIDs": edit.FileIDs,
		}
		path := "/api/federated/chats/" + chat.ID + "/messages/" + messageID
		if threadID != "" {
			path = "/api/federated/chats/" + chat.ID + "/threads/" + threadID + "/messages/" + messageID
		}
		s.queueFederation(ctx, domain, "PATCH", path, body)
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

	stored, err := s.store.GetMessage(ctx, chat.ID, messageID)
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

	if err := s.store.DeleteRawMessage(ctx, chat.ID, messageID); err != nil {
		return err
	}

	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventMessageDeleted, Data: map[string]string{keyChatID: chat.ID, keyMessageID: messageID}})
	}
	if s.fed != nil && s.cfg != nil && (chat.RemoteServer == "" || chat.LocalChat) {
		senderDomain := RemoteServerFromID(stored.FromID)
		seen := make(map[string]struct{})
		for _, memberID := range chat.Members {
			domain := s.remoteServerFromID(memberID)
			if domain == "" || domain == s.cfg.Server.Domain || domain == senderDomain {
				continue
			}
			if _, ok := seen[domain]; ok {
				continue
			}
			seen[domain] = struct{}{}
			s.queueFederation(ctx, domain, "DELETE", "/api/federated/chats/"+chat.ID+"/messages/"+messageID, nil)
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

	s.broadcastTyping(chat, userID, nick, active)
	if s.fed == nil || s.cfg == nil || (chat.RemoteServer != "" && !chat.LocalChat) {
		return
	}
	senderDomain := RemoteServerFromID(userID)
	seen := make(map[string]struct{})
	for _, memberID := range chat.Members {
		domain := s.remoteServerFromID(memberID)
		if domain == "" || domain == s.cfg.Server.Domain || domain == senderDomain {
			continue
		}
		if _, ok := seen[domain]; ok {
			continue
		}
		seen[domain] = struct{}{}
		s.queueFederation(ctx, domain, "POST", "/api/federated/chats/"+chat.ID+"/typing", map[string]any{
			"userId": userID, keyNick: nick, "active": active,
		})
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
	// NextSince continues the delta, same contract as SyncResponse.
	NextSince   string `json:"nextSince,omitempty"`
	NextSinceID string `json:"nextSinceId,omitempty"`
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

	fedChatIDs := s.store.GetFederatedChatIDs(ctx, serverDomain)

	// Like the client sync, snapshot the cursor before any read: a row
	// committed during this request must stay ahead of the saved cursor.
	serverNow := time.Now().UTC()

	msgPage, err := s.store.MessagesChangedSince(ctx, fedChatIDs, since, sinceID, limit)
	if err != nil {
		return SyncFederatedResponse{}, err
	}
	threadPage, err := s.store.ThreadMessagesChangedSince(ctx, fedChatIDs, since, sinceID, limit)
	if err != nil {
		return SyncFederatedResponse{}, err
	}
	deletedPage, err := s.store.DeletedMessagesSince(ctx, fedChatIDs, since, sinceID, limit)
	if err != nil {
		return SyncFederatedResponse{}, err
	}
	reactionPage, err := s.store.ReactionsChangedSince(ctx, fedChatIDs, since, sinceID, limit)
	if err != nil {
		return SyncFederatedResponse{}, err
	}
	reactionDeletionPage, err := s.store.ReactionDeletionsSince(ctx, fedChatIDs, since, sinceID, limit)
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

	nextSince, nextSinceID := nextSyncCursor(
		cursorPage{msgPage.NextSince, msgPage.NextID, msgPage.HasMore},
		cursorPage{threadPage.NextSince, threadPage.NextID, threadPage.HasMore},
		cursorPage{deletedPage.NextSince, deletedPage.NextID, deletedPage.HasMore},
		cursorPage{reactionPage.NextSince, reactionPage.NextID, reactionPage.HasMore},
		cursorPage{reactionDeletionPage.NextSince, reactionDeletionPage.NextID, reactionDeletionPage.HasMore},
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
		NextSince:         nextSince,
		NextSinceID:       nextSinceID,
	}, nil
}

// federatedChats describes the chats a peer shares with this server.
func (s *Service) federatedChats(ctx context.Context, chatIDs []string) ([]FederatedChatDTO, error) {
	if len(chatIDs) == 0 {
		return []FederatedChatDTO{}, nil
	}

	chats, err := s.store.GetChatsByIDs(ctx, chatIDs)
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
		activeCalls, err = s.store.ActiveGroupCallsByChats(ctx, ownedIDs)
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
	if name == "" || len(name) > groupNameMaxLen {
		return ChatView{}, ErrGroupNameInvalid
	}
	updated, err := s.store.UpdateChatName(ctx, chatID, name)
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
	if err := s.store.DeleteGroupCallsByChat(ctx, chat.ID); err != nil {
		return err
	}
	if err := s.store.DeleteChat(ctx, chat.ID); err != nil {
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
func (s *Service) CreateFederatedGroup(
	ctx context.Context,
	chatID, name, ownerID string,
	members []string,
	ownerServer, localServer string,
) (ChatView, bool, error) {

	if chatID == "" || name == "" || ownerID == "" || len(members) == 0 {
		return ChatView{}, false, ErrFederatedMembersNotValid
	}
	// The peer chooses the name; bound it like a local group name so it cannot
	// bloat every chat list it lands in.
	if utf8.RuneCountInString(name) > groupNameMaxLen {
		return ChatView{}, false, ErrGroupNameInvalid
	}
	if !UserIDBelongsToServer(ownerID, ownerServer) {
		return ChatView{}, false, ErrFederatedMembersNotValid
	}
	local := false
	for _, memberID := range members {
		if UserIDBelongsToServer(memberID, localServer) {
			local = true
			// A local member must be a real account: a ghost id would create
			// a chat nobody can leave or open, and would leave a phantom row
			// in every member list.
			if _, ok := s.store.GetUserByID(ctx, memberID); !ok {
				return ChatView{}, false, ErrFederatedMembersNotValid
			}
		}
	}
	if !local {
		return ChatView{}, false, ErrFederatedMembersNotValid
	}
	if existing, ok := s.store.GetChat(ctx, chatID); ok {
		if existing.RemoteServer != ownerServer || existing.OwnerID != ownerID {
			return ChatView{}, false, ErrFederatedMembersNotValid
		}
		for _, memberID := range members {
			if err := s.store.AddChatMember(ctx, chatID, memberID, 0); err != nil {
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
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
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
	senderDomain := RemoteServerFromID(in.FromID)
	seen := make(map[string]struct{})
	for _, memberID := range chat.Members {
		domain := s.remoteServerFromID(memberID)
		if domain == "" || domain == s.cfg.Server.Domain || domain == senderDomain {
			continue
		}
		if _, ok := seen[domain]; ok {
			continue
		}
		seen[domain] = struct{}{}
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
		}
		path := "/api/federated/chats/" + chat.ID + "/messages"
		if in.ThreadID != "" {
			body["threadId"] = in.ThreadID
			body["threadParentId"] = in.ThreadParentID
			path = "/api/federated/chats/" + chat.ID + "/threads/" + in.ThreadID + "/messages"
		}
		// The relay must survive a slow or briefly unavailable peer: the
		// outbox retries it instead of dropping the message after the
		// incoming request's context is cancelled.
		s.queueFederation(ctx, domain, "POST", path, body)
	}
}

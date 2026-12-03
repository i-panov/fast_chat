package service

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"fast_chat/model"
	"fast_chat/sse"
	"fast_chat/store"
)

// Message domain errors. Handlers map a specific error to an HTTP status and a
// stable user-facing message; the service never depends on the transport.
var (
	ErrEmptyMessage        = errors.New("empty message")
	ErrMessageTooLong      = errors.New("message too long")
	ErrMessageIDInvalid    = errors.New("message id is too long")
	ErrInvalidCoordinates  = errors.New("invalid coordinates")
	ErrTooManyFiles        = errors.New("too many files")
	ErrThreadNotFound      = errors.New("thread not found")
	ErrMessageNotFound     = errors.New("message not found")
	ErrNotYourMessage      = errors.New("not your message")
	ErrEditingNotAllowed   = errors.New("editing not allowed")
	ErrEditWindowExpired   = errors.New("edit window expired")
	ErrDeletingNotAllowed  = errors.New("deleting not allowed")
	ErrDeleteWindowExpired = errors.New("delete window expired")
	ErrDeleteForbidden     = errors.New("forbidden")
	ErrThreadOnThread      = errors.New("cannot create thread on a thread message")
	ErrThreadAlreadyExists = errors.New("thread already exists")
	ErrReadInputRequired   = errors.New("messageIds and chatId are required")
	ErrTooManyReadIDs      = errors.New("too many message IDs")
	// ErrMessageIDConflict aliases the store sentinel: two distinct
	// sentinels with identical text would make errors.Is mapping in the
	// transport a trap (one entry, two identities).
	ErrMessageIDConflict = store.ErrMessageIDConflict
)

// E2E payload validation errors. The server does not decrypt messages but
// verifies the envelope shape so garbage does not pollute storage.
var (
	ErrMissingEncryptedPayload   = errors.New("missing encrypted payload")
	ErrEncryptedPayloadTooLarge  = errors.New("encrypted payload too large")
	ErrInvalidEncryptedPayload   = errors.New("invalid encrypted payload JSON")
	ErrUnsupportedPayloadVersion = errors.New("unsupported encrypted payload version")
	ErrInvalidNonce              = errors.New("invalid nonce")
	ErrMissingEnvelopes          = errors.New("missing envelopes")
	ErrEmptyKeyID                = errors.New("empty keyId in envelope")
	ErrInvalidBox                = errors.New("invalid box in envelope")
)

const (
	DefaultMessagesLimit = 30
	MaxMessagesLimit     = 100
	MaxMessageLen        = 10000
	// EncryptedMaxLen bounds E2E ciphertext: base64 of (plaintext + 16-byte
	// tag); a generous cap so server-side validation still rejects absurd
	// payloads while the plaintext length is enforced client-side first.
	EncryptedMaxLen  = 100000
	MaxMessageFiles  = 10
	MaxReadByMembers = 100
	// MaxMessageIDLen bounds the client-supplied message id. Ids are global
	// primary keys, so an unbounded value would bloat the table and every
	// index it appears in.
	MaxMessageIDLen = 128

	// MaxEncryptedPayloadLen bounds encryptedPayload JSON. One envelope per
	// member is ~200 bytes, so 64 KiB keeps large E2EE groups workable while
	// still rejecting absurd payloads.
	MaxEncryptedPayloadLen = 65536
	// xchachaNonceLen is libsodium crypto_aead_xchacha20poly1305_ietf_NPUBBYTES.
	xchachaNonceLen = 24
	// easyBoxLen is crypto_box_easy for a 32-byte message key: MAC (16) +
	// message key (32), with the sender's key carried separately.
	easyBoxLen = 48
	// x25519KeyLen is a raw X25519 public key.
	x25519KeyLen = 32
	// ed25519KeyLen and ed25519SigLen describe the account identity key and
	// its detached signature over the sender binding.
	ed25519KeyLen = 32
	ed25519SigLen = 64
)

// Realtime event names and payload keys used by the message domain.
const (
	eventNewMessage       = "new_message"
	eventThreadMessageNew = "thread_message_new"
	eventMessageDelivered = "message_delivered"
	eventMessageUpdated   = "message_updated"
	eventThreadMessageUpd = "thread_message_updated"
	eventMessageDeleted   = "message_deleted"
	eventMessageRead      = "message_read"
	eventThreadCreated    = "thread_created"
	eventMessageReactions = "message_reactions_updated"

	keyMessage   = "message"
	keyMessageID = "messageId"
	keyThreadID  = "threadId"
	keyReaderID  = "readerId"
	keyReadAt    = "readAt"
	keyReactions = "reactions"
)

// MessageWithStatus extends a Message with delivery/read metadata shown to
// the requesting user. Its JSON shape matches the pre-migration transport DTO.
type MessageWithStatus struct {
	model.Message
	DeliveryStatus string   `json:"deliveryStatus,omitempty"`
	ReadBy         []string `json:"readBy,omitempty"`
}

// SendMessageInput carries the validated, decoded fields of a send request.
type SendMessageInput struct {
	ID               string
	Text             string
	ReplyToID        string
	FileIDs          []string
	FileHashes       []string
	Location         *model.Location
	Encrypted        bool
	EncryptedPayload string
}

// EditPayload holds the resolved fields of a message edit after the request
// was decoded and patch semantics applied.
type EditPayload struct {
	Text                string
	FileIDs             []string
	FileHashes          []string
	RawLocation         json.RawMessage
	Location            *model.Location
	ClearLocation       bool
	Encrypted           bool
	EncryptedPayload    string
	EncryptedPtr        *bool
	EncryptedPayloadPtr *string
}

// DecodedEditRequest is the JSON-decoded form of an edit request, before the
// store-fallback and patch semantics have been applied.
type DecodedEditRequest struct {
	Text             string          `json:"text"`
	FileIDs          []string        `json:"fileIDs,omitempty"`
	FileHashes       []string        `json:"fileHashes,omitempty"`
	Location         json.RawMessage `json:"location"`
	ClearLocation    bool            `json:"clearLocation"`
	Encrypted        *bool           `json:"encrypted"`
	EncryptedPayload *string         `json:"encryptedPayload"`
}

// ParseEditPayload applies the effective encryption fields, keeping stored
// values when the client omitted them (old clients, location-only edits). It
// validates only what the client sent; store fallbacks were already accepted
// at creation time. The returned error carries a client-safe message.
func ParseEditPayload(req *DecodedEditRequest, storedEncrypted bool, storedPayload string) (*EditPayload, error) {
	encrypted := req.Encrypted != nil && *req.Encrypted
	payload := ""
	if req.EncryptedPayload != nil {
		payload = *req.EncryptedPayload
	}

	if req.Encrypted == nil {
		encrypted = storedEncrypted
	}
	if req.EncryptedPayload == nil {
		payload = storedPayload
	}

	// Validate only what the client sent. Fallbacks from the store were
	// already accepted when the message was created, so values
	// must not block edits of the text/location.
	if req.Encrypted != nil || req.EncryptedPayload != nil {
		if err := ValidateEncryptedPayload(encrypted, payload); err != nil {
			return nil, err
		}
	}

	location, clearLocation, locErr := parseLocationPatch(req.Location)
	if locErr != nil {
		return nil, locErr
	}
	// clearLocation from the request takes precedence (new clients send it
	// when the encrypted content no longer carries a location).
	if req.ClearLocation {
		clearLocation = true
	}

	text := strings.TrimSpace(req.Text)

	maxLen := MaxMessageLen
	if encrypted {
		maxLen = EncryptedMaxLen
	}
	if utf8.RuneCountInString(text) > maxLen {
		return nil, ErrMessageTooLong
	}

	if len(req.FileIDs) > MaxMessageFiles {
		return nil, ErrTooManyFiles
	}

	return &EditPayload{
		Text:                text,
		FileIDs:             req.FileIDs,
		FileHashes:          req.FileHashes,
		RawLocation:         req.Location,
		Location:            location,
		ClearLocation:       clearLocation,
		Encrypted:           encrypted,
		EncryptedPayload:    payload,
		EncryptedPtr:        req.Encrypted,
		EncryptedPayloadPtr: req.EncryptedPayload,
	}, nil
}

// ValidateEncryptedPayload checks the structure and size of an encrypted
// payload envelope. It never decrypts.
func ValidateEncryptedPayload(encrypted bool, payload string) error {
	if !encrypted {
		return nil
	}

	if payload == "" {
		return ErrMissingEncryptedPayload
	}

	if len(payload) > MaxEncryptedPayloadLen {
		return ErrEncryptedPayloadTooLarge
	}

	var data struct {
		V           int    `json:"v"`
		Nonce       string `json:"nonce"`
		SenderKey   string `json:"senderKey"`
		IdentityKey string `json:"identityKey"`
		IdentitySig string `json:"identitySig"`
		Envelopes   []struct {
			KeyID      string `json:"keyId"`
			KeyVersion int    `json:"keyVersion"`
			Box        string `json:"box"`
			Nonce      string `json:"nonce"`
		} `json:"envelopes"`
	}

	if err := json.Unmarshal([]byte(payload), &data); err != nil {
		return ErrInvalidEncryptedPayload
	}

	if data.V != 3 {
		return ErrUnsupportedPayloadVersion
	}

	senderKey, err := decodeEncryptedBase64(data.SenderKey)
	if err != nil || len(senderKey) != x25519KeyLen {
		return ErrInvalidEncryptedPayload
	}
	identityKey, keyErr := decodeEncryptedBase64(data.IdentityKey)
	identitySig, sigErr := decodeEncryptedBase64(data.IdentitySig)
	if keyErr != nil || sigErr != nil ||
		len(identityKey) != ed25519KeyLen || len(identitySig) != ed25519SigLen {

		return ErrInvalidEncryptedPayload
	}

	// XChaCha20 nonce is exactly 24 bytes (libsodium
	// crypto_aead_xchacha20poly1305_ietf_NPUBBYTES).
	nonceRaw, err := decodeEncryptedBase64(data.Nonce)
	if err != nil || len(nonceRaw) != xchachaNonceLen {
		return ErrInvalidNonce
	}

	if len(data.Envelopes) == 0 {
		return ErrMissingEnvelopes
	}

	for _, envelope := range data.Envelopes {
		if envelope.KeyID == "" {
			return ErrEmptyKeyID
		}
		if envelope.KeyVersion < 1 {
			return ErrInvalidEncryptedPayload
		}
		boxRaw, err := decodeEncryptedBase64(envelope.Box)
		if err != nil || len(boxRaw) != easyBoxLen {
			return ErrInvalidBox
		}
		nonceRaw, nonceErr := decodeEncryptedBase64(envelope.Nonce)
		if nonceErr != nil || len(nonceRaw) != xchachaNonceLen {
			return ErrInvalidNonce
		}
	}

	return nil
}

// decodeEncryptedBase64 accepts both standard and URL-safe base64, with or
// without padding. The browser (libsodium) and Python SDK emit URL-safe
// values while older clients and tests use StdEncoding.
func decodeEncryptedBase64(value string) ([]byte, error) {
	encodings := []*base64.Encoding{
		base64.RawURLEncoding,
		base64.URLEncoding,
		base64.RawStdEncoding,
		base64.StdEncoding,
	}
	for _, encoding := range encodings {
		raw, err := encoding.DecodeString(value)
		if err == nil {
			return raw, nil
		}
	}
	return nil, ErrInvalidEncryptedPayload
}

// ValidateSendInput validates the common send constraints shared between
// plain and thread sends. The text is trimmed in place.
func (s *Service) ValidateSendInput(input *SendMessageInput) error {
	input.Text = strings.TrimSpace(input.Text)

	// The client id becomes a global primary key: a 1MB body must not be
	// able to store a message id (and its indexes) of that size.
	if len(input.ID) > MaxMessageIDLen || len(input.ReplyToID) > MaxMessageIDLen {
		return ErrMessageIDInvalid
	}

	if input.Text == "" && len(input.FileIDs) == 0 && len(input.FileHashes) == 0 && input.Location == nil {
		return ErrEmptyMessage
	}

	maxLen := MaxMessageLen
	if input.Encrypted {
		maxLen = EncryptedMaxLen
	}

	if utf8.RuneCountInString(input.Text) > maxLen {
		return ErrMessageTooLong
	}

	if input.Location != nil && !ValidCoords(input.Location.Lat, input.Location.Lng) {
		return ErrInvalidCoordinates
	}

	return nil
}

// EnrichOwnMessage builds the message-with-status view of a message the
// requesting user authored.
func (s *Service) EnrichOwnMessage(
	msg *model.Message,
	deliveryStatuses map[string]string,
	readersByMsg map[string][]string,
	showReadBy bool,
) MessageWithStatus {

	result := MessageWithStatus{Message: *msg}

	status := "sent"
	if st, ok := deliveryStatuses[msg.ID]; ok {
		status = st
	}
	result.DeliveryStatus = status
	if showReadBy {
		if readers, ok := readersByMsg[msg.ID]; ok {
			result.ReadBy = readers
		}
	}

	return result
}

// EnrichMessagesWithStatuses decorates messages with files and read/delivery
// metadata for the requesting user. Returns nil when messages is empty so the
// transport can fall back to the raw (empty) list.
func (s *Service) EnrichMessagesWithStatuses(
	ctx context.Context,
	messages []model.Message,
	chat *model.Chat,
	userID string,
	missingIDs []string,
) []MessageWithStatus {

	if len(messages) == 0 {
		return nil
	}

	s.attachGroupCallViews(ctx, messages)

	ids := make([]string, len(messages))
	for i := range messages {
		ids[i] = messages[i].ID
	}

	filesByMsg, err := s.store.GetMessageFilesBatch(ctx, ids)
	if err == nil {
		for i := range messages {
			messages[i].Files = filesByMsg[messages[i].ID]
		}
	}

	s.attachReactions(ctx, messages, userID)

	// Only fetch statuses for messages that are missing from client cache.
	statusIDs := ids
	if len(missingIDs) > 0 {
		missingSet := make(map[string]bool, len(missingIDs))
		for _, id := range missingIDs {
			missingSet[id] = true
		}
		statusIDs = make([]string, 0, len(missingIDs))
		for _, id := range ids {
			if missingSet[id] {
				statusIDs = append(statusIDs, id)
			}
		}
	}

	readStatuses, _ := s.store.GetMessageReadStatusesBatch(ctx, statusIDs, userID)    //nolint:errcheck // best-effort: failure is not actionable
	deliveryStatuses, _ := s.store.GetMessageDeliveryStatuses(ctx, statusIDs, userID) //nolint:errcheck // best-effort: failure is not actionable

	showReadBy := len(chat.Members) <= MaxReadByMembers
	var readersByMsg map[string][]string
	if showReadBy {
		readersByMsg, _ = s.store.GetMessageReadStatusesForSender(ctx, statusIDs, userID) //nolint:errcheck // best-effort: failure is not actionable
	}

	result := make([]MessageWithStatus, len(messages))
	for idx := range messages {
		msg := messages[idx]
		result[idx] = MessageWithStatus{Message: msg}

		if msg.FromID == userID {
			result[idx] = s.EnrichOwnMessage(&msg, deliveryStatuses, readersByMsg, showReadBy)
		} else if status, ok := readStatuses[msg.ID]; ok {
			// Other's message: show read status for current user.
			result[idx].DeliveryStatus = status
		}
	}

	return result
}

// GetMessages returns a page of messages with status enrichment. A storage
// failure is reported (not an empty page): an empty list is
// indistinguishable from "end of history" to the client, which could
// then wrongly discard its cache.
func (s *Service) GetMessages(
	ctx context.Context,
	chat *model.Chat,
	userID string,
	limit int,
	before string,
	missingIDs []string,
) ([]MessageWithStatus, string, error) {

	messages, nextCursor, _, err := s.store.GetMessagesPaginatedE(ctx, chat.ID, limit, before)
	if err != nil {
		return nil, "", err
	}

	result := s.EnrichMessagesWithStatuses(ctx, messages, chat, userID, missingIDs)

	return result, nextCursor, nil
}

// GetThreadMessages returns a page of thread messages with files attached.
// Storage failures propagate like in GetMessages.
func (s *Service) GetThreadMessages(ctx context.Context, threadID, userID string, limit int, before string) ([]model.Message, string, error) {
	messages, nextCursor, _, err := s.store.GetThreadMessagesPaginatedE(ctx, threadID, limit, before)
	if err != nil {
		return nil, "", err
	}

	if len(messages) > 0 {
		ids := make([]string, len(messages))
		for i := range messages {
			ids[i] = messages[i].ID
		}

		filesByMsg, err := s.store.GetMessageFilesBatch(ctx, ids)
		if err == nil {
			for i := range messages {
				messages[i].Files = filesByMsg[messages[i].ID]
			}
		}
		s.attachReactions(ctx, messages, userID)
	}

	return messages, nextCursor, nil
}

// botChatEncryptionMode resolves the encryption mode of a chat with a bot. A
// soft-deleted local bot is gone: the chat keeps the history, but accepting a
// message would write into a queue nobody polls. A remote bot chat has no
// local bot row by design and keeps the cached mode, and an admin-disabled bot
// stays writable because its queue is consumed again after re-enabling.
func (s *Service) botChatEncryptionMode(ctx context.Context, chat *model.Chat) (string, error) {
	if chat.BotID == "" {
		return "", nil
	}
	if bot, ok := s.store.GetBot(ctx, chat.BotID); ok {
		return bot.EncryptionMode, nil
	}
	if chat.RemoteServer == "" {
		return "", ErrBotNotActive
	}

	return chat.BotEncryptionMode, nil
}

// validateBotMessageMode enforces the bot's encryption mode on an outgoing
// message. An empty mode means the chat is not a bot chat.
func validateBotMessageMode(mode string, encrypted, hasLocation bool) error {
	switch mode {
	case "":
		return nil
	case EncryptionModeE2EE:
		if !encrypted {
			return ErrBotEncryptionRequired
		}
		if hasLocation {
			return ErrBotMarkupInvalid
		}

		return nil
	default:
		if encrypted {
			return ErrBotEncryptionForbidden
		}

		return nil
	}
}

// SendMessage persists a message in a chat. The chat is authoritative: a
// thread id only selects the container, so the chat a message is written under
// is always chat.ID.
func (s *Service) SendMessage(
	ctx context.Context,
	chat *model.Chat,
	threadID string,
	fromID string,
	fromNick string,
	input *SendMessageInput,
) (*model.Message, error) {

	msg, _, err := s.SendMessageWithResult(ctx, chat, threadID, fromID, fromNick, input)

	return msg, err
}

// SendMessageWithResult also reports whether the row was newly created. The
// transport uses it to avoid a second federated POST and push fan-out when an
// offline retry reuses the same message id.
func (s *Service) SendMessageWithResult(
	ctx context.Context,
	chat *model.Chat,
	threadID string,
	fromID string,
	fromNick string,
	input *SendMessageInput,
) (*model.Message, bool, error) {

	if err := ValidateEncryptedPayload(input.Encrypted, input.EncryptedPayload); err != nil {
		return nil, false, err
	}

	if err := s.ValidateSendInput(input); err != nil {
		return nil, false, err
	}
	botMode, err := s.botChatEncryptionMode(ctx, chat)
	if err != nil {
		return nil, false, err
	}
	if err := validateBotMessageMode(botMode, input.Encrypted, input.Location != nil); err != nil {
		return nil, false, err
	}
	if err := s.ensureNotBlocked(ctx, chat, fromID); err != nil {
		return nil, false, err
	}

	// Resolve the attachments the sender is allowed to use. The client sends
	// file ids for uploads it just made and content hashes for files it
	// already owns; anything else is dropped rather than attached.
	fileIDs := s.ResolveMessageFiles(ctx, fromID, input.FileIDs, input.FileHashes)
	if chat.BotID != "" && botMode == EncryptionModeE2EE && !s.filesEncrypted(ctx, fileIDs) {
		return nil, false, ErrBotEncryptionRequired
	}

	if len(fileIDs) > MaxMessageFiles {
		return nil, false, ErrTooManyFiles
	}

	// Resolve drops foreign references: re-check emptiness on what is actually
	// attached, or a text-less message naming only someone else's files would
	// be stored empty.
	if input.Text == "" && len(fileIDs) == 0 && input.Location == nil {
		return nil, false, ErrEmptyMessage
	}

	msg, created, err := s.store.AddMessage(
		ctx, chat.ID, threadID, fromID, fromNick, input.Text,
		input.ID, input.ReplyToID, input.Location, input.Encrypted, input.EncryptedPayload,
	)
	if err != nil {
		return nil, false, err
	}

	// A retry from the offline outbox reuses the id it already got. The stored
	// row comes back as the answer, but the members already received this event
	// the first time, so broadcasting it again would repeat a message they have
	// already seen under the same id. The attachments are still repaired: a
	// previous attempt may have failed between the row insert and the link.
	if len(fileIDs) > 0 {
		msg.Files = s.linkMessageFiles(ctx, msg.ID, fileIDs)
	}

	if !created {
		return msg, false, nil
	}

	s.notifyMessageSent(ctx, chat, msg, threadID, fromID)
	if threadID == "" && chat.BotID != "" {
		s.AppendBotMessageUpdate(ctx, chat.ID, msg)
		if bot, ok := s.store.GetBot(ctx, chat.BotID); ok && bot.IsMaster {
			s.HandleRootBotCommand(ctx, chat, msg)
		}
	}

	return msg, true, nil
}

// linkMessageFiles attaches the resolved uploads to a stored message and
// returns them for the response. A link failure is logged at Warn: the message
// is then delivered without attachments, and a retry with the same id repairs
// the missing links.
func (s *Service) linkMessageFiles(ctx context.Context, messageID string, fileIDs []string) []model.FileInfo {
	if err := s.store.AddMessageFiles(ctx, messageID, fileIDs); err != nil {
		log().Warn("failed to link files to message", "messageID", messageID, "err", err)
	}

	files, err := s.store.GetMessageFiles(ctx, messageID)
	if err != nil {
		log().Warn("failed to load message files", "messageID", messageID, "err", err)

		return nil
	}

	return files
}

// notifyMessageSent broadcasts a new message to all chat members. Delivery
// is only recorded for recipients currently online, and the sender receives
// a single aggregated receipt: Hub.Send drops offline recipients silently,
// so marking everyone would lie about offline delivery and emit N-1
// duplicates to the sender.
func (s *Service) notifyMessageSent(ctx context.Context, chat *model.Chat, msg *model.Message, threadID, senderID string) {
	// A new message brings a chat back to a member who deleted it for
	// themselves: otherwise the push arrives, but the chat stays hidden and
	// its history is never synced again.
	if err := s.store.ClearChatDeletesForChat(ctx, chat.ID); err != nil {
		log().Warn("failed to unhide chat after a new message", "chat", chat.ID, "err", err)
	}

	eventName := eventNewMessage
	// A local new_message carries the message itself, like the federation and
	// bot paths do. Thread messages keep the extra threadId wrapper.
	var eventData any = msg
	if threadID != "" {
		eventName = eventThreadMessageNew
		eventData = map[string]any{keyThreadID: threadID, keyMessage: msg}
	}

	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventName, Data: eventData})
	}

	delivered := false

	for _, memberID := range chat.Members {
		if memberID == senderID {
			continue
		}

		if !s.store.IsOnline(memberID) {
			continue
		}

		// Mark as delivered for online members (ignore errors - best effort).
		_ = s.store.MarkMessagesDelivered(ctx, []string{msg.ID}, memberID) //nolint:errcheck // best-effort: failure is not actionable
		delivered = true
	}

	if delivered {
		s.sendEvent(senderID, sse.Event{
			Event: eventMessageDelivered,
			Data: map[string]any{
				keyMessageID: msg.ID,
				keyChatID:    chat.ID,
			},
		})
	}
}

// EditMessage loads, authorizes and edits a message, resolving file hashes
// and setting files. It returns the updated message plus the resolved edit
// payload so the transport can fan out federation/push payloads unchanged.
//
//nolint:gocyclo,gocognit,cyclop // edit validation, bot mode, files, location and threads share one flow.
func (s *Service) EditMessage(
	ctx context.Context,
	chatID string,
	threadID string,
	messageID string,
	userID string,
	req *DecodedEditRequest,
	editTTL int,
) (model.Message, EditPayload, error) {
	// chatID is always the real chat: the store resolves the container from
	// threadID itself, so a thread id from another chat cannot be used to
	// address a message in this one.
	msg, err := s.store.GetMessage(ctx, chatID, messageID)
	if err != nil {
		return model.Message{}, EditPayload{}, ErrMessageNotFound
	}

	if msg.FromID != userID {
		return model.Message{}, EditPayload{}, ErrNotYourMessage
	}

	// One read serves the block check and the bot-mode checks below: the chat
	// cannot change between them, and loading it twice per edit is waste.
	chat, hasChat := s.store.GetChat(ctx, chatID)

	if hasChat {
		if err := s.ensureNotBlocked(ctx, chat, userID); err != nil {
			return model.Message{}, EditPayload{}, err
		}
	}

	if editTTL < 0 {
		return model.Message{}, EditPayload{}, ErrEditingNotAllowed
	}

	if editTTL > 0 && time.Since(msg.CreatedAt) > time.Duration(editTTL)*time.Second {
		return model.Message{}, EditPayload{}, ErrEditWindowExpired
	}

	edit, err := ParseEditPayload(req, msg.Encrypted, msg.EncryptedPayload)
	if err != nil {
		return model.Message{}, EditPayload{}, err
	}

	if hasChat && chat.BotID != "" {
		mode := chat.BotEncryptionMode
		if bot, found := s.store.GetBot(ctx, chat.BotID); found {
			mode = bot.EncryptionMode
		}
		if mode == EncryptionModeE2EE {
			if !edit.Encrypted {
				return model.Message{}, EditPayload{}, ErrBotEncryptionRequired
			}
			if edit.Location != nil {
				return model.Message{}, EditPayload{}, ErrBotMarkupInvalid
			}
		} else if edit.Encrypted {
			return model.Message{}, EditPayload{}, ErrBotEncryptionForbidden
		}
	}

	hasLocation := edit.Location != nil

	if edit.Text == "" && len(edit.FileIDs) == 0 && len(edit.FileHashes) == 0 && !hasLocation && !edit.ClearLocation {
		return model.Message{}, EditPayload{}, ErrEmptyMessage
	}

	// Resolve the attachments the editor is allowed to use. Files the editor
	// does not own are dropped: a file id that leaked from another chat must
	// not become a way to pull the content into a message.
	fileIDs := s.ResolveMessageFiles(ctx, userID, edit.FileIDs, edit.FileHashes)
	if hasChat && chat.BotID != "" {
		mode := chat.BotEncryptionMode
		if bot, found := s.store.GetBot(ctx, chat.BotID); found {
			mode = bot.EncryptionMode
		}
		if mode == EncryptionModeE2EE && !s.filesEncrypted(ctx, fileIDs) {
			return model.Message{}, EditPayload{}, ErrBotEncryptionRequired
		}
	}

	if len(fileIDs) > MaxMessageFiles {
		return model.Message{}, EditPayload{}, ErrTooManyFiles
	}

	// Resolve drops foreign references: re-check emptiness on what is actually
	// attached, or an edit naming only someone else's files would wipe the
	// message to empty.
	if edit.Text == "" && len(fileIDs) == 0 && !hasLocation && !edit.ClearLocation {
		return model.Message{}, EditPayload{}, ErrEmptyMessage
	}

	updated, err := s.store.EditMessage(
		ctx, chatID, threadID, messageID, userID, edit.Text,
		edit.Location, edit.ClearLocation, edit.EncryptedPtr, edit.EncryptedPayloadPtr,
	)
	if err != nil {
		return model.Message{}, EditPayload{}, err
	}

	// A client that sends only hashes still replaces the attachments, so the
	// decision to rewrite them is taken from the request, not from the
	// resolved list.
	if edit.FileIDs != nil || len(edit.FileHashes) > 0 {
		if err := s.store.SetMessageFiles(ctx, messageID, fileIDs); err != nil {
			log().Info("failed to set message files", "err", err)
		}
	}

	// The client replaces the whole cached row on message_updated, so the
	// response must carry the full state. Sending only the fields the edit
	// touched would erase attachments and reactions downstream.
	files, ferr := s.store.GetMessageFiles(ctx, messageID)
	if ferr != nil {
		log().Info("failed to load message files after edit", "err", ferr)
	} else {
		updated.Files = files
	}

	reactionSeed := []model.Message{updated}
	s.attachReactions(ctx, reactionSeed, userID)
	updated.Reactions = reactionSeed[0].Reactions

	return updated, *edit, nil
}

// BroadcastMessageUpdated fans out an edit/update event to every chat member.
// The reactions aggregate is viewer-specific (Me marks the reader's own emoji),
// so it is recomputed per member instead of pushing the editor's copy to
// everyone.
func (s *Service) BroadcastMessageUpdated(ctx context.Context, chat *model.Chat, threadID string, message *model.Message) {
	rows, haveRows := s.reactionRowsFor(ctx, message)

	for _, memberID := range chat.Members {
		payload := message
		if haveRows {
			copied := *message
			copied.Reactions = reactionSummaries(rows, memberID)
			payload = &copied
		}

		if threadID != "" {
			s.sendEvent(memberID, sse.Event{
				Event: eventThreadMessageUpd,
				Data: map[string]any{
					keyThreadID: threadID,
					keyMessage:  payload,
				},
			})

			continue
		}

		s.sendEvent(memberID, sse.Event{Event: eventMessageUpdated, Data: payload})
	}
}

// reactionRowsFor loads the raw reaction rows of a message that carries an
// aggregate, so per-viewer summaries can be rebuilt without one query per
// member. A message without reactions needs none.
func (s *Service) reactionRowsFor(ctx context.Context, message *model.Message) ([]model.MessageReaction, bool) {
	if message == nil || len(message.Reactions) == 0 {
		return nil, false
	}

	rows, err := s.store.GetMessageReactionRows(ctx, message.ID)
	if err != nil {
		log().Warn("failed to reload reactions for the broadcast", "messageID", message.ID, "err", err)

		return nil, false
	}

	return rows, true
}

// DeleteMessage loads, authorizes and deletes a message, broadcasting the
// tombstones to every member. The chat is authoritative, as in SendMessage.
func (s *Service) DeleteMessage(ctx context.Context, chat *model.Chat, messageID, userID string, deleteTTL int) error {
	msg, err := s.store.GetMessage(ctx, chat.ID, messageID)
	if err != nil {
		return ErrMessageNotFound
	}

	if msg.FromID != userID {
		return ErrNotYourMessage
	}

	if deleteTTL < 0 {
		return ErrDeletingNotAllowed
	}

	if deleteTTL > 0 && time.Since(msg.CreatedAt) > time.Duration(deleteTTL)*time.Second {
		return ErrDeleteWindowExpired
	}

	if err := s.store.DeleteMessage(ctx, chat.ID, messageID, userID); err != nil {
		return ErrDeleteForbidden
	}

	// The delete must stay possible, but a blocked pair must not exchange
	// notifications: only the author's own streams hear about it then.
	members := chat.Members
	if s.ensureNotBlocked(ctx, chat, userID) != nil {
		members = []string{userID}
	}

	for _, memberID := range members {
		s.sendEvent(memberID, sse.Event{Event: eventMessageDeleted, Data: map[string]string{keyChatID: chat.ID, keyMessageID: messageID}})
	}

	return nil
}

// MarkMessagesRead marks a batch of messages read by the user and notifies
// every distinct author (excluding self) with a read receipt.
func (s *Service) MarkMessagesRead(ctx context.Context, chatID, userID string, messageIDs []string) error {
	if len(messageIDs) == 0 || chatID == "" {
		return ErrReadInputRequired
	}

	if len(messageIDs) > 100 {
		return ErrTooManyReadIDs
	}

	// Get messages filtered by chat ID to verify ownership.
	messages, err := s.store.GetMessagesByIDs(ctx, messageIDs, chatID)
	if err != nil {
		return err
	}

	validIDs := make([]string, len(messages))
	markAt := time.Time{}
	for i := range messages {
		validIDs[i] = messages[i].ID
		if messages[i].CreatedAt.After(markAt) {
			markAt = messages[i].CreatedAt
		}
	}

	// One instant for the stored row and the broadcast receipt: the client
	// compares the two.
	now := time.Now().UTC()

	if err := s.store.MarkMessagesReadAt(ctx, validIDs, userID, now); err != nil {
		return err
	}

	// The chat list counts a message as unread until the member's read mark
	// passes it. Moving the mark to the newest message actually read (rather
	// than to now) keeps a message committed after this query unread, and an
	// empty batch does not clear the whole badge.
	if !markAt.IsZero() {
		if err := s.store.SetChatLastRead(ctx, chatID, userID, markAt); err != nil {
			return err
		}
	}

	// Collect unique authors (excluding self and anyone in a block with the
	// reader): a read receipt is a signal, and a block must silence it too.
	authors := make(map[string]bool)
	for i := range messages {
		if messages[i].FromID == userID || s.IsBlockedBetween(ctx, userID, messages[i].FromID) {
			continue
		}
		authors[messages[i].FromID] = true
	}

	for authorID := range authors {
		var authorMsgIDs []string
		for i := range messages {
			if messages[i].FromID == authorID {
				authorMsgIDs = append(authorMsgIDs, messages[i].ID)
			}
		}

		for _, msgID := range authorMsgIDs {
			s.sendEvent(authorID, sse.Event{
				Event: eventMessageRead,
				Data: map[string]any{
					keyMessageID: msgID,
					keyReaderID:  userID,
					keyReadAt:    now,
				},
			})
		}
	}

	return nil
}

// CreateThread validates the parent message and creates a thread, broadcasting
// thread_created to every chat member.
func (s *Service) CreateThread(ctx context.Context, chat *model.Chat, chatID, messageID string) (*model.Thread, error) {
	msg, err := s.store.GetMessage(ctx, chatID, messageID)
	if err != nil {
		return nil, ErrMessageNotFound
	}

	// A message that already lives inside a thread cannot parent another
	// thread.
	if msg.Kind == model.MessageKindGroupCall {
		return nil, store.ErrSystemMessageReadOnly
	}
	if msg.ThreadID != "" {
		return nil, ErrThreadOnThread
	}

	if _, exists := s.store.GetThreadByParentMessage(ctx, chatID, messageID); exists {
		return nil, ErrThreadAlreadyExists
	}

	thread, err := s.store.CreateThread(ctx, chatID, messageID, msg.Text, msg.FromNick)
	if err != nil {
		return nil, err
	}

	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventThreadCreated, Data: thread})
	}
	s.RelayThreadCreated(ctx, chat, thread, "")

	return thread, nil
}

// GetThreads returns all threads for a chat.
func (s *Service) GetThreads(ctx context.Context, chatID string) []model.Thread {
	return s.store.GetThreadsForChat(ctx, chatID)
}

// ValidCoords reports whether the coordinates are within WGS84 bounds.
func ValidCoords(lat, lng float64) bool {
	return lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180
}

// nullLiteral is the JSON null marker, shared by the location-patch checks
// below so the literal is not repeated.
const nullLiteral = "null"

// parseLocationPatch mirrors the transport's location patch semantics: empty
// means "not sent", "null" clears, otherwise it validates bounds. Both
// coordinates must be present: an empty object would otherwise decode to the
// zero value and pin the message to (0,0).
func parseLocationPatch(raw json.RawMessage) (*model.Location, bool, error) {
	if len(raw) == 0 {
		return nil, false, nil
	}

	trimmed := strings.TrimSpace(string(raw))
	if trimmed == nullLiteral {
		return nil, true, nil
	}

	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return nil, false, ErrInvalidCoordinates
	}

	if _, ok := fields["lat"]; !ok {
		return nil, false, ErrInvalidCoordinates
	}

	if _, ok := fields["lng"]; !ok {
		return nil, false, ErrInvalidCoordinates
	}

	// Explicit nulls decode to the zero value and would pin the message to
	// (0,0): reject them like missing keys.
	if string(fields["lat"]) == nullLiteral || string(fields["lng"]) == nullLiteral {
		return nil, false, ErrInvalidCoordinates
	}

	var loc model.Location
	if err := json.Unmarshal(raw, &loc); err != nil {
		return nil, false, ErrInvalidCoordinates
	}

	if !ValidCoords(loc.Lat, loc.Lng) {
		return nil, false, ErrInvalidCoordinates
	}

	return &loc, false, nil
}

// FederatedThread describes a thread creation relayed by a peer.
type FederatedThread struct {
	Peer              string
	ID                string
	ParentMessageID   string
	ParentMessageText string
	ParentMessageFrom string
	CreatedAt         time.Time
}

// ApplyFederatedThread creates the replica of a thread a peer reported. The
// parent message must already be present (the relay always follows it); a
// mismatch is retried rather than turning into a permanent dangling thread.
func (s *Service) ApplyFederatedThread(ctx context.Context, chat *model.Chat, in *FederatedThread) (*model.Thread, error) {
	if chat == nil || in.ID == "" || in.ParentMessageID == "" {
		return nil, ErrThreadNotFound
	}

	parent, err := s.store.GetMessage(ctx, chat.ID, in.ParentMessageID)
	if err != nil {
		return nil, ErrMessageNotFound
	}

	createdAt := in.CreatedAt
	if createdAt.IsZero() || createdAt.After(time.Now().UTC()) {
		createdAt = time.Now().UTC()
	}

	thread := &model.Thread{
		ID:                in.ID,
		ChatID:            chat.ID,
		ParentMessageID:   in.ParentMessageID,
		ParentMessageText: parent.Text,
		ParentMessageFrom: parent.FromNick,
		CreatedAt:         createdAt,
	}
	created, err := s.store.UpsertRemoteThread(ctx, thread)
	if err != nil {
		return nil, err
	}
	if created {
		for _, memberID := range chat.Members {
			s.sendEvent(memberID, sse.Event{Event: eventThreadCreated, Data: thread})
		}
	}

	// On the owner server the thread must reach the other member servers.
	s.RelayThreadCreated(ctx, chat, thread, in.Peer)

	return thread, nil
}

// RelayThreadCreated forwards a thread creation to the other servers that
// hold the chat. exceptPeer skips the server the event came from.
func (s *Service) RelayThreadCreated(
	ctx context.Context,
	chat *model.Chat,
	thread *model.Thread,
	exceptPeer string,
) {

	if s == nil || s.cfg == nil || s.fed == nil || chat == nil || thread == nil {
		return
	}

	body := map[string]any{
		"id":                thread.ID,
		"parentMessageId":   thread.ParentMessageID,
		"parentMessageText": thread.ParentMessageText,
		"parentMessageFrom": thread.ParentMessageFrom,
		"createdAt":         thread.CreatedAt,
	}
	path := "/api/federated/chats/" + chat.ID + "/threads"

	targets := make(map[string]struct{})
	if chat.RemoteServer != "" {
		targets[chat.RemoteServer] = struct{}{}
	} else if chat.Type == chatTypeGroup {
		for _, memberID := range chat.Members {
			domain := s.remoteServerFromID(memberID)
			if domain != "" {
				targets[domain] = struct{}{}
			}
		}
	}

	for domain := range targets {
		if domain == s.cfg.Server.Domain || domain == exceptPeer {
			continue
		}
		s.queueFederation(ctx, domain, "POST", path, body)
	}
}

// ensureFederatedThread recreates the thread row of an inbound thread message
// when the separate creation event was missed. The thread id is derived from
// the parent message, so the parent can be found without extra metadata; an
// older random id falls back to a row with an unresolved parent instead of
// dropping the message.
func (s *Service) ensureFederatedThread(ctx context.Context, chat *model.Chat, threadID, parentID string, createdAt time.Time) error {
	if threadID == "" {
		return nil
	}
	if existing, ok := s.store.GetThread(ctx, threadID); ok {
		if existing.ChatID != chat.ID {
			return ErrThreadNotFound
		}
		return nil
	}

	if parentID == "" {
		parentID = threadID
	}
	parentText, parentFrom := "", ""
	if parent, err := s.store.GetMessage(ctx, chat.ID, parentID); err == nil {
		parentText = parent.Text
		parentFrom = parent.FromNick
	}
	if createdAt.IsZero() || createdAt.After(time.Now().UTC()) {
		createdAt = time.Now().UTC()
	}

	thread := &model.Thread{
		ID:                threadID,
		ChatID:            chat.ID,
		ParentMessageID:   parentID,
		ParentMessageText: parentText,
		ParentMessageFrom: parentFrom,
		CreatedAt:         createdAt,
	}
	created, err := s.store.UpsertRemoteThread(ctx, thread)
	if err != nil {
		return err
	}
	if created {
		for _, memberID := range chat.Members {
			s.sendEvent(memberID, sse.Event{Event: eventThreadCreated, Data: thread})
		}
	}

	return nil
}

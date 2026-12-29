// Package model provides data types for the chat application.
package model

import "time"

type User struct {
	ID          string `gorm:"primaryKey"                           json:"id"`
	Email       string `gorm:"uniqueIndex;not null"                 json:"email"`
	Username    string `gorm:"column:username;uniqueIndex;not null" json:"username"`
	DisplayName string `gorm:"not null;default:''"                  json:"displayName,omitempty"`
	IsBot       bool   `gorm:"not null;default:false"               json:"isBot,omitempty"`
	// IsAdmin grants the moderation endpoints. It is set from the server
	// administrator list, never by the user itself.
	IsAdmin bool `gorm:"not null;default:false" json:"isAdmin,omitempty"`
	// Banned blocks authentication. Banning revokes every session of the
	// account, so a stolen token dies with the ban.
	Banned bool `gorm:"not null;default:false" json:"banned,omitempty"`
	// Token is the plaintext token returned once by CreateUserWithSession.
	// It is deliberately not persisted: sessions hold only the hash.
	Token             string `gorm:"-"                   json:"-"`
	Online            bool   `gorm:"default:false"       json:"online"`
	PublicKey         string `gorm:"not null;default:''" json:"-"` // master E2E X25519 public key (base64)
	IdentityPublicKey string `gorm:"not null;default:''" json:"-"` // master Ed25519 identity public key (base64)
	// KeyIdentitySig is the Ed25519 identity signature over
	// "account-key:<version>|<publicKey>", letting clients verify that the
	// account identity vouches for the published encryption key.
	KeyIdentitySig string `gorm:"not null;default:''" json:"-"`
	// KeyVersion is the current version of the master encryption key. Old
	// private keys stay in the password-encrypted backup.
	KeyVersion   int       `gorm:"not null;default:1"  json:"-"`
	KeyBackup    string    `gorm:"not null;default:''" json:"-"` // client-encrypted private key backup blob (base64)
	KeyBackupAt  time.Time `gorm:"default:null"        json:"-"` // when the backup blob was last written
	AvatarFileID string    `gorm:"default:''"          json:"-"` // profile avatar file
}

type PublicUser struct {
	ID          string `json:"id"`
	Username    string `json:"username"`
	Nick        string `json:"nick"`
	DisplayName string `json:"displayName,omitempty"`
	IsBot       bool   `json:"isBot,omitempty"`
	IsAdmin     bool   `json:"isAdmin,omitempty"`
	Online      bool   `json:"online"`
	AvatarURL   string `json:"avatarUrl,omitempty"`
}

func (u *User) Public() PublicUser {
	display := u.DisplayName
	if display == "" {
		display = u.Username
	}
	out := PublicUser{
		ID: u.ID, Username: u.Username, Nick: display, DisplayName: display,
		IsBot: u.IsBot, Online: u.Online,
	}
	if u.AvatarFileID != "" {
		out.AvatarURL = "/api/files/" + u.AvatarFileID
	}
	return out
}

func PublicUsers(users []User) []PublicUser {
	out := make([]PublicUser, len(users))
	for i := range users {
		out[i] = users[i].Public()
	}

	return out
}

type Chat struct {
	ID           string    `gorm:"primaryKey"              json:"id"`
	Type         string    `gorm:"default:'private';index" json:"type"`
	Name         string    `gorm:"default:''"              json:"name"`
	OwnerID      string    `gorm:"default:''"              json:"ownerId"`
	AvatarFileID string    `gorm:"default:''"              json:"-"`
	Members      []string  `gorm:"-"                       json:"-"`
	CreatedAt    time.Time `gorm:"not null"                json:"createdAt"`
	RemoteServer string    `gorm:"default:''"              json:"-"`
	// BotID marks a 1-1 chat with a bot (local or remote).
	BotID string `gorm:"default:'';index" json:"botId,omitempty"`
	// BotEncryptionMode is cached for remote bots; local bots resolve it live.
	BotEncryptionMode string `gorm:"default:''" json:"botEncryptionMode,omitempty"`
	// Description is the channel blurb shown in the header and invite cards.
	Description string `gorm:"default:''" json:"description,omitempty"`
	// EncryptionMode decides how channel posts are encrypted: "server" for a
	// public channel (content is public by definition), "e2ee" for a private
	// one. Empty means "not a channel" and follows the per-message flag.
	EncryptionMode string `gorm:"default:''" json:"encryptionMode,omitempty"`
	// Username is the channel handle (@name) in the same namespace as user
	// nicknames. Empty means "no public handle" (private channels).
	Username string `gorm:"default:''" json:"username,omitempty"`
	// KeyRotationRequired is set when an E2EE channel admin roster changed
	// (demotion or removal): new posts are rejected until a newer channel key
	// version is published, so the former admin cannot read further posts
	// with the old private key. It is internal state, not exposed as JSON.
	KeyRotationRequired bool `gorm:"not null;default:false" json:"-"`
	// Roles holds the member roles loaded with the chat. Not persisted on the
	// chat row itself: it is a projection of chat_members.role.
	Roles map[string]string `gorm:"-" json:"-"`
	// FederatedPeer is the authenticated peer of the current inbound action.
	// It is not persisted; the transport sets it so service code can tell a
	// direct peer action from a relayed one.
	FederatedPeer string `gorm:"-" json:"-"`
	// LocalChat marks the copy of a locally owned chat used for a peer action.
	// RemoteServer is temporarily set to the peer for legacy author checks, so
	// without this flag relay guards cannot tell it from a replica.
	LocalChat bool `gorm:"-" json:"-"`
}

type ReplyToInfo struct {
	MessageID string     `json:"messageId"`
	Text      string     `json:"text"`
	FromNick  string     `json:"fromNick"`
	Files     []FileInfo `json:"files,omitempty"`
	Location  *Location  `json:"location,omitempty"`
}

type Location struct {
	Lat float64 `json:"lat"`
	Lng float64 `json:"lng"`
}

type File struct {
	ID           string `gorm:"primaryKey;not null" json:"id"`
	Hash         string `gorm:"not null"            json:"hash"`
	MimeType     string `gorm:"not null"            json:"mimeType"`
	Size         int64  `gorm:"not null"            json:"size"`
	OriginalName string `gorm:"not null"            json:"originalName"`
	StoragePath  string `gorm:"not null"            json:"-"`
	// UploadedBy is the user who uploaded the file. Attachment rights are
	// derived from it: only the uploader may attach the file to a message.
	// Without that rule a leaked file id (or a content hash) would let
	// anyone re-attach a file and keep access to it after leaving a chat.
	//
	// An empty value marks a record written before the column existed.
	UploadedBy string `gorm:"index;not null;default:''" json:"-"`
	// RemoteServer is set on a metadata-only placeholder for a federated
	// attachment. The bytes stay on that server and are proxied on demand.
	RemoteServer string `gorm:"not null;default:''" json:"-"`
	// Encrypted marks a file whose bytes are ciphertext.
	Encrypted bool      `gorm:"not null;default:false" json:"-"`
	CreatedAt time.Time `gorm:"not null"               json:"createdAt"`
}

type MessageFile struct {
	MessageID string `gorm:"primaryKey"`
	FileID    string `gorm:"primaryKey"`
}

type FileInfo struct {
	ID           string `json:"id"`
	MimeType     string `json:"mimeType"`
	Size         int64  `json:"size"`
	OriginalName string `json:"originalName"`
	FileType     string `json:"fileType"`
	URL          string `json:"url"`
	// Hash is the SHA-256 hex digest of the plaintext file content. Used by the
	// client to match decryption keys to files (keys are indexed by hash, not
	// file ID, because IDs differ between sender and receiver).
	Hash string `json:"hash"`
}

// ToFileInfo describes a file for the client.
//
// The classification follows the MIME type. The client applies the same rule
// (fileTypeForMime in frontend/src/utils/fileType.ts) to the files whose real
// type only the sender knows: the server only sees the ciphertext of an
// encrypted upload.
func (f *File) ToFileInfo() FileInfo {
	ft := "file"
	if len(f.MimeType) >= 6 && f.MimeType[:6] == "image/" {
		ft = "photo"
	} else if len(f.MimeType) >= 6 && f.MimeType[:6] == "video/" {
		ft = "video"
	} else if len(f.MimeType) >= 6 && f.MimeType[:6] == "audio/" {
		ft = "audio"
	}

	return FileInfo{
		ID:           f.ID,
		MimeType:     f.MimeType,
		Size:         f.Size,
		OriginalName: f.OriginalName,
		FileType:     ft,
		URL:          "/api/files/" + f.ID,
		Hash:         f.Hash,
	}
}

// Message kinds. The database stores "text" for ordinary user content; cards
// are system messages attached to another row (for example a group call).
const (
	MessageKindText      = "text"
	MessageKindGroupCall = "group_call"
)

// Message is a single chat message.
//
// CreatedAt and UpdatedAt deliberately carry no column default. GORM resolves
// a `default:` tag into a concrete time.Time while parsing the schema and
// renders it as a literal column DEFAULT. Because that resolved value is
// non-nil, the create callback substitutes it into every INSERT that omits
// the field, in preference to GORM's own autoCreateTime/autoUpdateTime
// tracking. An insert that omits them therefore stores midnight of the first
// AutoMigrate run and then fails the `updated_at >= since` filter of the sync
// delta. See migrations.RepairFrozenUpdatedAt.
type Message struct {
	ID string `gorm:"primaryKey" json:"id"`
	// ChatID is always the chat the message belongs to, including for thread
	// messages; ThreadID carries the thread and is empty for chat messages.
	// Overloading ChatID with the thread id would hide thread messages from
	// every chat-scoped query (deletion, read receipts, file access).
	ChatID string `gorm:"not null" json:"chatId"`
	// ThreadID stays nullable on purpose. AutoMigrate adds a new column as
	// NULL for existing rows, and the pass that normalises those NULLs to the
	// empty string runs after it; declaring NOT NULL would fail on the rows
	// that exist at that moment. Queries therefore use threadIDIsEmpty, which
	// treats NULL as chat level. No index tag is needed because
	// idx_messages_thread_created already leads with this column.
	ThreadID         string `json:"threadId,omitempty"`
	FromID           string `gorm:"not null"               json:"fromId"`
	FromNick         string `gorm:"not null"               json:"fromNick"`
	Text             string `gorm:"not null"               json:"text"`
	Encrypted        bool   `gorm:"not null;default:false" json:"encrypted"`
	EncryptedPayload string `gorm:"not null;default:''"    json:"encryptedPayload"`
	// ViewCount is the number of channel readers who have seen this post. It
	// replaces per-reader message_read_statuses rows and the readBy list for
	// channels, where thousands of subscribers would make them unbounded.
	ViewCount int `gorm:"not null;default:0" json:"viewCount,omitempty"`
	// Kind separates user content from system cards. The column default is
	// text, so writers leave the zero value empty and the database stores
	// "text" even for rows that predate the column.
	Kind   string `gorm:"not null;default:'text'" json:"kind,omitempty"`
	CallID string `gorm:"index"                   json:"callId,omitempty"`
	// GroupCall is the card's view, filled by the service on read and never
	// persisted: the authoritative row is group_calls.
	GroupCall   *GroupCallView        `gorm:"-"                  json:"groupCall,omitempty"`
	CreatedAt   time.Time             `gorm:"not null"           json:"createdAt"`
	UpdatedAt   time.Time             `gorm:"not null"           json:"-"`
	EditedAt    *time.Time            `json:"editedAt,omitempty"`
	ReplyTo     *ReplyToInfo          `gorm:"serializer:json"    json:"replyTo,omitempty"`
	Location    *Location             `gorm:"serializer:json"    json:"location,omitempty"`
	ReplyMarkup *InlineKeyboardMarkup `gorm:"serializer:json"    json:"replyMarkup,omitempty"`
	// Mentions are the member ids named in the message. Storing ids, not text,
	// lets the server raise mention badges and mention pushes without reading
	// encrypted message content.
	Mentions  []string          `gorm:"serializer:json" json:"mentions,omitempty"`
	Files     []FileInfo        `gorm:"-"               json:"files,omitempty"`
	Reactions []ReactionSummary `gorm:"-"               json:"reactions,omitempty"`
	// SecretExpiresAt marks a message that carries a one-time secret (a bot
	// token) and must be redacted from durable storage after this instant.
	SecretExpiresAt *time.Time `gorm:"index" json:"-"`
}

// ReactionSummary is the aggregate of one emoji on a message. Me tells the
// requesting user whether their own reaction is part of the count.
type ReactionSummary struct {
	Emoji string `json:"emoji"`
	Count int    `json:"count"`
	Me    bool   `json:"me,omitempty"`
}

// MessageReaction is one user's emoji on one message. The composite primary
// key makes "same emoji twice" idempotent.
type MessageReaction struct {
	MessageID string    `gorm:"primaryKey" json:"messageId"`
	UserID    string    `gorm:"primaryKey" json:"userId"`
	Emoji     string    `gorm:"primaryKey" json:"emoji"`
	CreatedAt time.Time `gorm:"not null"   json:"createdAt"`
}

// ReactionDeletion records that a user removed a reaction. The row is a
// tombstone for federation catch-up: without it a peer that was offline when
// the removal happened would keep showing the reaction forever. It is deleted
// again when the same user adds that emoji back.
type ReactionDeletion struct {
	MessageID string    `gorm:"primaryKey" json:"messageId"`
	UserID    string    `gorm:"primaryKey" json:"userId"`
	Emoji     string    `gorm:"primaryKey" json:"emoji"`
	RemovedAt time.Time `gorm:"not null"   json:"removedAt"`
}

// UserDevice is one E2EE device key. Phase B keys messages to the device,
// not to the account: id is the stable device/session identifier.
type UserDevice struct {
	ID          string     `gorm:"primaryKey"          json:"id"`
	UserID      string     `gorm:"index;not null"      json:"userId"`
	PublicKey   string     `gorm:"not null"            json:"publicKey"`
	KeyBackup   string     `gorm:"not null;default:''" json:"-"`
	KeyBackupAt *time.Time `json:"-"`
	CreatedAt   time.Time  `gorm:"not null"            json:"createdAt"`
	LastSeenAt  time.Time  `gorm:"not null"            json:"lastSeenAt"`
	RevokedAt   *time.Time `gorm:"index"               json:"revokedAt,omitempty"`
}

// UserBlock is a local block: blocker does not want content or calls from
// blocked. Composite key makes the relation idempotent.
type UserBlock struct {
	BlockerID string    `gorm:"primaryKey" json:"blockerId"`
	BlockedID string    `gorm:"primaryKey" json:"blockedId"`
	CreatedAt time.Time `gorm:"not null"   json:"createdAt"`
}

// LastMessage is the brief of the newest chat-level message, used by the chat
// list. Text is empty for encrypted messages: only the client can decrypt it.
type LastMessage struct {
	ID        string    `json:"id"`
	FromID    string    `json:"fromId"`
	CreatedAt time.Time `json:"createdAt"`
	Encrypted bool      `json:"encrypted"`
	Kind      string    `json:"kind"`
	Text      string    `json:"text"`
}

// PinnedChat is a chat pinned by one user. The pin is per user, not a property
// of the chat: two members of the same group keep their own lists.
type PinnedChat struct {
	UserID   string    `gorm:"primaryKey" json:"userId"`
	ChatID   string    `gorm:"primaryKey" json:"chatId"`
	PinnedAt time.Time `gorm:"not null"   json:"pinnedAt"`
}

// ChatPin is a message pinned in a chat. Composite key: one pin per message.
type ChatPin struct {
	ChatID    string    `gorm:"primaryKey" json:"chatId"`
	MessageID string    `gorm:"primaryKey" json:"messageId"`
	PinnedBy  string    `gorm:"not null"   json:"pinnedBy"`
	CreatedAt time.Time `gorm:"not null"   json:"createdAt"`
}

type DeletedMessage struct {
	ChatID    string    `gorm:"primaryKey"     json:"chatId"`
	MessageID string    `gorm:"primaryKey"     json:"messageId"`
	DeletedAt time.Time `gorm:"index;not null" json:"deletedAt"`
}

// ChatInvite is a link that lets a user join a channel. A token is random and
// unguessable; expiry and max-uses cap its lifetime, and revoked_at disables it
// without deleting the row (so old links still report "revoked" rather than
// "not found").
// PeerKey is the TOFU-pinned public key of a federation peer. Persisting it
// means a pin survives a restart and can be rotated through the admin API
// without losing the trust anchor.

// FederationPolicy is the single-row configuration of which peers may
// federate with this server. Mode is "open" (default), "allowlist" (only
// listed domains) or "blocklist" (all except listed domains).
type FederationPolicy struct {
	// ID is always 1: the policy is a singleton row, independent of its mode.
	ID        int       `gorm:"primaryKey;autoIncrement:false" json:"-"`
	Mode      string    `gorm:"not null"                       json:"mode"`
	Allowlist string    `json:"allowlist"` // comma-separated canonical domains
	Blocklist string    `json:"blocklist"` // comma-separated canonical domains
	UpdatedAt time.Time `json:"updatedAt"`
}

// ServerSettingsID is the fixed primary key of the singleton settings row.
const ServerSettingsID = 1

// ServerSettings is the mutable, singleton server configuration edited in
// the admin panel. Nil TTL fields mean "not overridden": the effective value
// falls back to the YAML config and then to the built-in default.
type ServerSettings struct {
	ID               int       `gorm:"primaryKey;autoIncrement:false"`
	MessageEditTTL   *int      `gorm:"column:message_edit_ttl"`
	MessageDeleteTTL *int      `gorm:"column:message_delete_ttl"`
	UpdatedAt        time.Time `gorm:"not null"`
	UpdatedBy        string    `gorm:"not null;default:''"`
}

type PeerKey struct {
	Domain    string    `gorm:"primaryKey"         json:"domain"`
	PublicKey string    `gorm:"not null"           json:"publicKey"`
	PinnedAt  time.Time `gorm:"not null"           json:"pinnedAt"`
	RotatedAt time.Time `json:"rotatedAt,omitzero"`
}

// ChatIntent maps a client-supplied idempotency key (used while retrying a
// queued group creation after a lost response) to the chat it created.
type ChatIntent struct {
	OwnerID   string    `gorm:"primaryKey" json:"ownerId"`
	IntentID  string    `gorm:"primaryKey" json:"intentId"`
	ChatID    string    `gorm:"not null"   json:"chatId"`
	CreatedAt time.Time `gorm:"not null"   json:"createdAt"`
}

type ChatInvite struct {
	Token     string     `gorm:"primaryKey"          json:"token"`
	ChatID    string     `gorm:"index;not null"      json:"chatId"`
	CreatedBy string     `gorm:"not null"            json:"createdBy"`
	CreatedAt time.Time  `gorm:"not null"            json:"createdAt"`
	ExpiresAt *time.Time `json:"expiresAt,omitempty"`
	MaxUses   *int       `json:"maxUses,omitempty"`
	Uses      int        `gorm:"not null;default:0"  json:"uses"`
	RevokedAt *time.Time `json:"revokedAt,omitempty"`
}

type DeletedChat struct {
	ChatID    string    `gorm:"primaryKey"     json:"chatId"`
	UserID    string    `gorm:"primaryKey"     json:"userId"`
	DeletedAt time.Time `gorm:"index;not null" json:"deletedAt"`
}

type PushSubscription struct {
	ID     string `gorm:"primaryKey"     json:"id"`
	UserID string `gorm:"index;not null" json:"userId"`
	// SessionID is the device session the subscription belongs to. An empty
	// value marks a legacy subscription written before sessions existed; it
	// is only delivered while the whole user is offline.
	SessionID string `gorm:"index;not null;default:''" json:"sessionId"`
	Endpoint  string `gorm:"uniqueIndex;not null"      json:"endpoint"`
	P256DH    string `gorm:"not null"                  json:"p256dh"` //nolint:tagliatelle // field names fixed by the Web Push protocol
	Auth      string `gorm:"not null"                  json:"auth"`
	// PayloadSecret is the per-subscription HMAC key used to sign push
	// payloads so the device can reject forged notifications.
	PayloadSecret string    `gorm:"not null;default:''" json:"-"`
	CreatedAt     time.Time `gorm:"not null"            json:"createdAt"`
}

type Thread struct {
	ID                string    `gorm:"primaryKey" json:"id"`
	ChatID            string    `gorm:"not null"   json:"chatId"`
	ParentMessageID   string    `gorm:"not null"   json:"parentMessageId"`
	ParentMessageText string    `gorm:"not null"   json:"parentMessageText"`
	ParentMessageFrom string    `gorm:"not null"   json:"parentMessageFrom"`
	CreatedAt         time.Time `gorm:"not null"   json:"createdAt"`
	MessageCount      int       `gorm:"default:0"  json:"messageCount"`
}

type MessageReadStatus struct {
	MessageID string    `gorm:"primaryKey"          json:"messageId"`
	UserID    string    `gorm:"primaryKey"          json:"userId"`
	Status    string    `gorm:"default:'delivered'" json:"status"` // delivered | read
	ReadAt    time.Time `gorm:"not null"            json:"readAt"`
}

// FederationOp is a server-to-server operation waiting to be delivered to a
// peer. The queue is what makes the delivery durable: an operation survives a
// restart of the process and is retried until the peer accepts it, so a peer
// that is down for a minute does not lose the message.
type FederationOp struct {
	ID            string    `gorm:"primaryKey"          json:"id"`
	RemoteServer  string    `gorm:"not null"            json:"remoteServer"`
	Method        string    `gorm:"not null"            json:"method"`
	Path          string    `gorm:"not null"            json:"path"`
	Body          string    `gorm:"not null;default:''" json:"body"`
	Attempts      int       `gorm:"not null;default:0"  json:"attempts"`
	NextAttemptAt time.Time `gorm:"not null"            json:"nextAttemptAt"`
	LastError     string    `gorm:"not null;default:''" json:"lastError"`
	CreatedAt     time.Time `gorm:"not null"            json:"createdAt"`
}

// FederationCursor is the catch-up position of a peer: the moment of the last
// delta that was taken from it.
type FederationCursor struct {
	RemoteServer string    `gorm:"primaryKey" json:"remoteServer"`
	LastSyncAt   time.Time `gorm:"not null"   json:"lastSyncAt"`
}

// Bot is the server-side profile of a bot user. The bot's username and
// display name live in users; this row only holds ownership and credentials.
type Bot struct {
	UserID         string `gorm:"primaryKey"                json:"id"` //nolint:tagliatelle // bot identity is exposed as id
	OwnerID        string `gorm:"index;not null"            json:"ownerId"`
	TokenHash      string `gorm:"uniqueIndex;not null"      json:"-"`
	TokenPrefix    string `gorm:"index;not null"            json:"-"`
	EncryptionMode string `gorm:"not null;default:'server'" json:"encryptionMode"`
	IsActive       bool   `gorm:"not null;default:true"     json:"isActive"`
	IsMaster       bool   `gorm:"not null;default:false"    json:"isMaster"`
	// DisabledByBan marks a bot that was active until its owner was banned,
	// so unban can restore exactly those bots.
	DisabledByBan bool `gorm:"not null;default:false" json:"-"`
	// DeletedAt marks a bot removed by its owner. The row stays so the bot's
	// chats and message history keep a valid author, but the bot disappears
	// from listings, search and the Bot API.
	DeletedAt *time.Time `gorm:"index"    json:"-"`
	CreatedAt time.Time  `gorm:"not null" json:"createdAt"`
	UpdatedAt time.Time  `gorm:"not null" json:"updatedAt"`
}

type BotChat struct {
	BotID     string    `gorm:"primaryKey"           json:"botId"`
	UserID    string    `gorm:"primaryKey"           json:"userId"`
	ChatID    string    `gorm:"uniqueIndex;not null" json:"chatId"`
	CreatedAt time.Time `gorm:"not null"             json:"createdAt"`
}

type BotUpdate struct {
	ID        uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	BotID     string    `gorm:"index;not null"           json:"-"`
	Type      string    `gorm:"not null"                 json:"type"`
	Payload   string    `gorm:"not null"                 json:"-"`
	CreatedAt time.Time `gorm:"not null"                 json:"createdAt"`
}

type BotCallbackQuery struct {
	ID         string     `gorm:"primaryKey"             json:"id"`
	BotID      string     `gorm:"index;not null"         json:"botId"`
	ChatID     string     `gorm:"index;not null"         json:"chatId"`
	MessageID  string     `gorm:"not null"               json:"messageId"`
	UserID     string     `gorm:"not null"               json:"userId"`
	Data       string     `gorm:"not null"               json:"data"`
	CreatedAt  time.Time  `gorm:"not null"               json:"createdAt"`
	AnsweredAt *time.Time `json:"answeredAt,omitempty"`
	AnswerText string     `gorm:"not null;default:''"    json:"-"`
	ShowAlert  bool       `gorm:"not null;default:false" json:"-"`
}

type BotFatherState struct {
	UserID    string    `gorm:"primaryKey"          json:"userId"`
	Step      string    `gorm:"not null"            json:"step"`
	Payload   string    `gorm:"not null;default:''" json:"-"`
	UpdatedAt time.Time `gorm:"not null"            json:"updatedAt"`
	ExpiresAt time.Time `gorm:"not null"            json:"expiresAt"`
}

type InlineKeyboardButton struct {
	Text         string `json:"text"`
	CallbackData string `json:"callback_data,omitempty"` //nolint:tagliatelle // Bot API uses snake_case
	URL          string `json:"url,omitempty"`
}

type InlineKeyboardMarkup struct {
	InlineKeyboard [][]InlineKeyboardButton `json:"inline_keyboard"` //nolint:tagliatelle // Bot API uses snake_case
}

// FederationDeadLetter is an outbox operation the worker gave up on. The row
// outlives the process: a dropped operation must stay inspectable and
// replayable after a restart, which an in-memory queue cannot offer.
type FederationDeadLetter struct {
	ID           string `gorm:"primaryKey"          json:"id"`
	RemoteServer string `gorm:"not null"            json:"remoteServer"`
	Method       string `gorm:"not null"            json:"method"`
	Path         string `gorm:"not null"            json:"path"`
	Body         string `gorm:"not null;default:''" json:"body"`
	Attempts     int    `gorm:"not null;default:0"  json:"attempts"`
	Reason       string `gorm:"not null;default:''" json:"reason"`
	LastError    string `gorm:"not null;default:''" json:"lastError"`
	// CreatedAt is when the operation was queued; DroppedAt is when the
	// worker gave up on it.
	CreatedAt time.Time `gorm:"not null"       json:"createdAt"`
	DroppedAt time.Time `gorm:"index;not null" json:"droppedAt"`
}

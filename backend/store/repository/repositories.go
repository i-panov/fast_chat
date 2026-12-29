// Package repository defines the domain storage contracts the service layer
// depends on. The current implementation is SQLite-backed (see store.Store's
// Repositories method); a future PostgreSQL implementation can satisfy the
// same interfaces without leaking GORM or *sql.DB types into the service.
package repository

import (
	"context"
	"time"

	"fast_chat/model"
)

// Repositories bundles the domain contracts. Services receive the interfaces
// they need; the concrete SQLite store is only wired once at startup.
type Repositories struct {
	Users       UserRepository
	Auth        AuthRepository
	Presence    PresenceRepository
	Admin       AdminRepository
	Chats       ChatRepository
	Invites     InviteRepository
	ChannelKeys ChannelKeyRepository
	Messages    MessageRepository
	Threads     ThreadRepository
	Reads       ReadRepository
	Reactions   ReactionRepository
	Pins        PinRepository
	Files       FileRepository
	Bots        BotRepository
	Push        PushRepository
	Blocks      BlockRepository
	GroupCalls  GroupCallRepository
	Federation  FederationRepository
	Aliases     AliasRepository
}

//nolint:interfacebloat // Domain contract mirrors the SQLite store surface; split only when a second backend needs narrower interfaces.
type AdminRepository interface {
	AddAdminAudit(ctx context.Context, entry *model.AdminAuditLog) error
	AdminFederationPeers(ctx context.Context) ([]string, error)
	AdminGetUser(ctx context.Context, userID string) (*model.User, error)
	AdminListAudit(ctx context.Context, limit int) ([]model.AdminAuditLog, error)
	AdminPatchUser(ctx context.Context, userID string, isAdmin, banned *bool, adminAudit, banAudit *model.AdminAuditLog) error
	AdminResetUserKeyVersion(ctx context.Context, userID string, version int, audit *model.AdminAuditLog) error
	AdminListBots(ctx context.Context) ([]model.Bot, error)
	AdminListChats(ctx context.Context, query string, limit, offset int) ([]model.Chat, int64, error)
	AdminListUsers(ctx context.Context, query string, limit, offset int) ([]model.User, int64, error)
	AdminRoleRevokedInPanel(ctx context.Context, userID string) (bool, error)
	AdminSetUserAdmin(ctx context.Context, userID string, admin bool, audit *model.AdminAuditLog) error
	AdminSetUserBanned(ctx context.Context, userID string, banned bool, audit *model.AdminAuditLog) error
	DeleteChatAsAdmin(ctx context.Context, chatID string, audit *model.AdminAuditLog) error
	DeleteMessageAsAdmin(ctx context.Context, chatID, messageID string, audit *model.AdminAuditLog) error
	GetServerSettings(ctx context.Context) (*model.ServerSettings, error)
	SetServerSettings(ctx context.Context, settings model.ServerSettings, audit *model.AdminAuditLog) error
}

type AliasRepository interface {
	DeleteContactAlias(ctx context.Context, ownerID, contactID string) error
	ListContactAliases(ctx context.Context, ownerID string) ([]model.ContactAlias, error)
	UpsertContactAlias(ctx context.Context, alias model.ContactAlias) error
}

//nolint:interfacebloat // Domain contract mirrors the SQLite store surface; split only when a second backend needs narrower interfaces.
type AuthRepository interface {
	CreateSession(ctx context.Context, userID, deviceID, deviceName, userAgent string, ttl time.Duration) (*model.Session, string, error)
	CreateSetupToken(email string, ttl time.Duration) string
	CreateSetupTokenE(email string, ttl time.Duration) (string, error)
	DeleteOldSessions(ctx context.Context, before time.Time) (int64, error)
	GetSessionByID(ctx context.Context, sessionID string) (*model.Session, bool)
	GetSessionByIDE(ctx context.Context, sessionID string) (*model.Session, error)
	GetSessionByToken(ctx context.Context, token string) (*model.Session, *model.User, bool)
	GetSessionsByIDs(ctx context.Context, sessionIDs []string) (map[string]model.Session, error)
	ListSessions(ctx context.Context, userID string) ([]model.Session, error)
	PeekSetupToken(token string) (string, bool)
	RefreshSession(ctx context.Context, sessionID string, ttl time.Duration) (*model.Session, string, error)
	RevokeAllSessions(ctx context.Context, userID string) (int64, error)
	RevokeSession(ctx context.Context, userID, sessionID string) error
	StoreCode(email, code string, ttl time.Duration)
	TrimSessions(ctx context.Context, userID string, limit int, keepID string) ([]string, error)
	VerifyCode(email, code string) bool
	VerifySetupToken(token string) (string, bool)
}

type BlockRepository interface {
	BlockUser(ctx context.Context, blockerID, blockedID string) error
	BlockedByIDs(ctx context.Context, userID string) ([]string, error)
	CountBlocksByUser(ctx context.Context, blockerID string) (int64, error)
	BlockedIDs(ctx context.Context, userID string) ([]string, error)
	IsBlockedBetween(ctx context.Context, firstID, secondID string) bool
	IsBlockedBetweenE(ctx context.Context, firstID, secondID string) (bool, error)
	UnblockUser(ctx context.Context, blockerID, blockedID string) error
}

//nolint:interfacebloat // Domain contract mirrors the SQLite store surface; split only when a second backend needs narrower interfaces.
type BotRepository interface {
	AnswerBotCallbackQuery(ctx context.Context, id, botID, text string, showAlert bool) error
	AppendBotUpdate(ctx context.Context, botID, updateType, payload string) (*model.BotUpdate, error)
	CountBotsByOwner(ctx context.Context, ownerID string) int64
	CountBotsByOwnerE(ctx context.Context, ownerID string) (int64, error)
	OpenBotChat(ctx context.Context, userID, botID, encryptionMode string) (*model.Chat, error)
	CreateBot(ctx context.Context, bot *model.Bot, initialChat *model.Chat) error
	CreateBotAccount(ctx context.Context, user *model.User, bot *model.Bot) error
	CreateBotCallbackQuery(ctx context.Context, q *model.BotCallbackQuery) error
	CreateBotChat(ctx context.Context, botID, userID, chatID string) error
	CreateBotUser(ctx context.Context, user *model.User) error
	DeleteBotFatherState(ctx context.Context, userID string) error
	DeleteBotUpdatesBefore(ctx context.Context, botID string, offset uint64) error
	GetBot(ctx context.Context, userID string) (*model.Bot, bool)
	GetBotE(ctx context.Context, userID string) (*model.Bot, error)
	GetBotByTokenHash(ctx context.Context, tokenHash string) (*model.Bot, bool)
	GetBotByTokenHashE(ctx context.Context, tokenHash string) (*model.Bot, error)
	GetBotCallbackQuery(ctx context.Context, id, botID string) (*model.BotCallbackQuery, bool)
	GetBotCallbackQueryE(ctx context.Context, id, botID string) (*model.BotCallbackQuery, error)
	GetBotChat(ctx context.Context, botID, userID string) (*model.BotChat, bool)
	GetBotChatE(ctx context.Context, botID, userID string) (*model.BotChat, error)
	GetBotChatByChatID(ctx context.Context, chatID string) (*model.BotChat, bool)
	GetBotChatByChatIDE(ctx context.Context, chatID string) (*model.BotChat, error)
	GetBotFatherState(ctx context.Context, userID string) (*model.BotFatherState, bool)
	GetBotFatherStateE(ctx context.Context, userID string) (*model.BotFatherState, error)
	GetBotUpdates(ctx context.Context, botID string, offset uint64, limit int) ([]model.BotUpdate, error)
	GetBotsByUserIDs(ctx context.Context, userIDs []string) map[string]*model.Bot
	ListBotsByOwner(ctx context.Context, ownerID string) ([]model.Bot, error)
	MigrateLegacyMasterBot(ctx context.Context, legacyID, newID, username, displayName string) error
	PruneBotData(ctx context.Context, before time.Time) error
	SetBotActive(ctx context.Context, userID string, active bool, audit *model.AdminAuditLog) error
	SetBotEncryptionKey(ctx context.Context, userID, publicKey, identityPublicKey string, expectedVersion int, keyVersion int) error
	SetBotEncryptionKeyWithSig(
		ctx context.Context,
		userID, publicKey, identityPublicKey, keyIdentitySig string,
		expectedVersion, keyVersion int,
	) error
	SetBotFatherState(ctx context.Context, state *model.BotFatherState) error
	SoftDeleteBot(ctx context.Context, botUserID string, audit *model.AdminAuditLog) error
	UpdateBotToken(ctx context.Context, userID, tokenHash, prefix string) error
}

type ChannelKeyRepository interface {
	ChannelKeys(ctx context.Context, chatID string) ([]model.ChannelKey, error)
	LatestChannelKey(ctx context.Context, chatID string) (*model.ChannelKey, bool)
	LatestChannelKeyE(ctx context.Context, chatID string) (*model.ChannelKey, error)
	PutChannelKey(ctx context.Context, key *model.ChannelKey) error
}

//nolint:interfacebloat // Domain contract mirrors the SQLite store surface; split only when a second backend needs narrower interfaces.
type ChatRepository interface {
	AddChatMember(ctx context.Context, chatID, userID string, maxMembers int) error
	ChatIDsByBotID(ctx context.Context, botID string) ([]string, error)
	ClearChatDeletes(ctx context.Context, chatID string, userIDs ...string) error
	ClearChatDeletesForChat(ctx context.Context, chatID string) error
	CountPinnedChats(ctx context.Context, userID string) (int, error)
	CreateChannel(ctx context.Context, name, ownerID, description, encryptionMode, username string) (*model.Chat, error)
	CreateChat(ctx context.Context, member1, member2, remoteServer string) (*model.Chat, error)
	CreateGroupChat(ctx context.Context, name, ownerID string, memberIDs []string, remoteServer string) (*model.Chat, error)
	CreateGroupChatWithIntent(ctx context.Context, intentID, name, ownerID string, memberIDs []string, remoteServer string) (*model.Chat, bool, error)
	CreateRemoteChat(ctx context.Context, chat *model.Chat) error
	DeleteChat(ctx context.Context, chatID string) error
	DeletedChatsSince(ctx context.Context, userID string, since time.Time, sinceID string, limit int) (DeltaPage[model.DeletedChat], error)
	EnsureSelfChat(ctx context.Context, userID string) (*model.Chat, error)
	GetChannelByUsername(ctx context.Context, username string) (*model.Chat, error)
	SetChannelKeyRotationRequired(ctx context.Context, chatID string, required bool) error
	GetChat(ctx context.Context, chatID string) (*model.Chat, bool)
	GetChatE(ctx context.Context, chatID string) (*model.Chat, error)
	GetChatsByAvatarFileID(ctx context.Context, fileID string) ([]string, error)
	GetChatsByIDs(ctx context.Context, ids []string) ([]model.Chat, error)
	GetFederatedChatIDs(ctx context.Context, remoteServer string) ([]string, error)
	HideChatForUser(ctx context.Context, chatID, userID string) error
	IsChatHidden(ctx context.Context, chatID, userID string) (bool, error)
	LastMessagesByChats(ctx context.Context, chatIDs []string) (map[string]*model.Message, error)
	PinChatLimited(ctx context.Context, userID, chatID string, limit int) (bool, error)
	PinnedChatsByUser(ctx context.Context, userID string) (map[string]time.Time, error)
	RemoveChatMember(ctx context.Context, chatID, userID string) error
	ReplaceChatMembers(ctx context.Context, chatID string, members []string) error
	SearchChannels(ctx context.Context, query, viewerID string) []ChannelSearchHit
	SetChatBot(ctx context.Context, chatID, botID, encryptionMode string) error
	SetMemberRole(ctx context.Context, chatID, userID, role string) error
	UnpinChat(ctx context.Context, userID, chatID string) error
	UpdateChannelMetadata(ctx context.Context, chatID, name, description, encryptionMode, username string) error
	UpdateChannelProfile(ctx context.Context, chatID string, description, username *string) error
	UpdateChatAvatar(ctx context.Context, chatID, fileID string) (*model.Chat, error)
	UpdateChatName(ctx context.Context, chatID, name string) (*model.Chat, error)
}

//nolint:interfacebloat // Domain contract mirrors the SQLite store surface; split only when a second backend needs narrower interfaces.
type FederationRepository interface {
	AddFederationDeadLetter(ctx context.Context, letter *model.FederationDeadLetter) error
	DeleteFederationDeadLetter(ctx context.Context, id string) error
	DeletePeerKey(ctx context.Context, domain string) error
	DeletePeerKeyWithAudit(ctx context.Context, domain string, audit *model.AdminAuditLog) error
	GetFederatedServers(ctx context.Context) ([]string, error)
	GetFederationCursor(ctx context.Context, remoteServer string) time.Time
	GetFederationDeadLetter(ctx context.Context, id string) (*model.FederationDeadLetter, error)
	GetFederationPolicy(ctx context.Context) (model.FederationPolicy, error)
	GetPeerKey(ctx context.Context, domain string) (*model.PeerKey, bool)
	GetPeerKeyE(ctx context.Context, domain string) (*model.PeerKey, error)
	ListFederationDeadLetters(ctx context.Context, limit int) ([]model.FederationDeadLetter, error)
	ReplayFederationDeadLetter(ctx context.Context, letterID string) (*model.FederationOp, error)
	ListPeerKeys(ctx context.Context) ([]model.PeerKey, error)
	SetFederationCursor(ctx context.Context, remoteServer string, at time.Time) error
	SetFederationPolicy(ctx context.Context, p model.FederationPolicy) error
	SetPeerKey(ctx context.Context, domain, publicKey string) error
	SetPeerKeyWithAudit(ctx context.Context, domain, publicKey string, audit *model.AdminAuditLog) error
}

//nolint:interfacebloat // Domain contract mirrors the SQLite store surface; split only when a second backend needs narrower interfaces.
type FileRepository interface {
	CreateRemoteFile(ctx context.Context, file *model.File) error
	DeleteOrphanFilesBefore(ctx context.Context, before time.Time, limit int) (int, []string, error)
	FindFileByHash(ctx context.Context, hash string) (*model.File, bool)
	FindFileByHashE(ctx context.Context, hash string) (*model.File, error)
	FindFileByHashAndName(ctx context.Context, hash, name, uploadedBy string) (*model.File, bool)
	FindFileByHashAndNameE(ctx context.Context, hash, name, uploadedBy string) (*model.File, error)
	FindFileByHashForUploader(ctx context.Context, hash, uploadedBy string) (*model.File, bool)
	FindFileByHashForUploaderE(ctx context.Context, hash, uploadedBy string) (*model.File, error)
	FindLegacyFileByHash(ctx context.Context, hash string) (*model.File, bool)
	FindLegacyFileByHashE(ctx context.Context, hash string) (*model.File, error)
	FileExistsByHashE(ctx context.Context, hash, uploadedBy string) (bool, error)
	GetFile(ctx context.Context, fileID string) (*model.File, error)
	GetFileChats(ctx context.Context, fileID string) ([]string, error)
	GetFilesByIDs(ctx context.Context, ids []string) map[string]*model.File
	PruneRemoteFilesBefore(ctx context.Context, before time.Time, limit int) (int64, error)
	SaveFile(ctx context.Context, hash, mimeType string, size int64, originalName, storagePath, uploadedBy string) (*model.File, error)
	SaveFileEncrypted(ctx context.Context, hash, mimeType string, size int64, originalName, storagePath, uploadedBy string, encrypted bool) (*model.File, error) //nolint:lll // signature mirrors the storage contract
	UnattachedFileBytes(ctx context.Context, userID string) (int64, error)
	UserFileBytes(ctx context.Context, userID string) (int64, error)
}

//nolint:interfacebloat // Domain contract mirrors the SQLite store surface; split only when a second backend needs narrower interfaces.
type GroupCallRepository interface {
	ActiveGroupCalls(ctx context.Context) ([]model.GroupCall, error)
	ActiveGroupCallsByChats(ctx context.Context, chatIDs []string) (map[string]*model.GroupCall, error)
	CreateGroupCall(ctx context.Context, chatID, starterID, callID, cardMessageID string) (*model.GroupCall, *model.Message, error)
	CreateGroupCallWithCreated(ctx context.Context, chatID, starterID, starterNick, callID, cardMessageID string) (*model.GroupCall, *model.Message, bool, error) //nolint:lll // signature mirrors the storage contract
	DeleteFederatedGroupCall(ctx context.Context, callID string) error
	DeleteGroupCallKeys(ctx context.Context, callID string) error
	DeleteGroupCallsByChat(ctx context.Context, chatID string) error
	EndActiveGroupCall(ctx context.Context, callID, reason string, endedAt time.Time) (*model.GroupCall, bool, error)
	EndGroupCall(ctx context.Context, callID, reason string, endedAt time.Time) (*model.GroupCall, bool)
	GetActiveGroupCall(ctx context.Context, chatID string) (*model.GroupCall, bool)
	GetGroupCall(ctx context.Context, callID string) (*model.GroupCall, bool)
	GetGroupCallByRoom(ctx context.Context, room string) (*model.GroupCall, bool)
	GroupCallsByIDs(ctx context.Context, callIDs []string) (map[string]*model.GroupCall, error)
	LatestGroupCallKey(ctx context.Context, callID string) (*model.GroupCallKey, bool)
	LatestGroupCallKeyE(ctx context.Context, callID string) (*model.GroupCallKey, error)
	MarkGroupCallStartAnnounced(ctx context.Context, callID string) (bool, error)
	MergeGroupCallParticipants(ctx context.Context, callID string, ids []string, peak int) error
	PruneGroupCallKeysBefore(ctx context.Context, before time.Time) (int64, error)
	PutGroupCallKey(ctx context.Context, key *model.GroupCallKey) error
	SetGroupCallPeak(ctx context.Context, callID string, peak int) error
	SetGroupCallRekeyBy(ctx context.Context, callID, rekeyBy string) error
	UpdateGroupCallParticipants(ctx context.Context, callID string, ids []string, peak int) error
	UpsertFederatedGroupCall(ctx context.Context, call *model.GroupCall) error
	UpsertGroupCallCard(ctx context.Context, card *model.Message) (bool, error)
}

//nolint:interfacebloat // Domain contract mirrors the SQLite store surface; split only when a second backend needs narrower interfaces.
type InviteRepository interface {
	AcceptInvite(ctx context.Context, token, userID string, maxMembers int) (string, error)
	CreateInvite(ctx context.Context, chatID, createdBy string, expiresAt *time.Time, maxUses *int) (*model.ChatInvite, error)
	DeleteChannelHandleReservation(ctx context.Context, handle string) error
	GetChannelHandleReservation(ctx context.Context, handle string) (*model.ChannelHandleReservation, bool)
	GetChannelHandleReservationE(ctx context.Context, handle string) (*model.ChannelHandleReservation, error)
	GetInvite(ctx context.Context, token string) (*model.ChatInvite, bool)
	GetInviteE(ctx context.Context, token string) (*model.ChatInvite, error)
	ListInvites(ctx context.Context, chatID string) ([]model.ChatInvite, error)
	ReserveChannelHandle(ctx context.Context, handle, chatID string, at time.Time) error
	RevokeInvite(ctx context.Context, token string) error
	UseInvite(ctx context.Context, token string) (string, error)
}

//nolint:interfacebloat // Domain contract mirrors the SQLite store surface; split only when a second backend needs narrower interfaces.
type MessageRepository interface {
	ClearMessageSecretExpiry(ctx context.Context, messageID string) error
	ExpireSecretMessages(ctx context.Context, now time.Time, replacement string) ([]model.Message, error)
	SetMessageSecretExpiry(ctx context.Context, messageID string, expiresAt time.Time) error
	AddMessage(ctx context.Context, chatID, threadID, fromID, fromNick, text, messageID, replyToID string, location *model.Location, encrypted bool, encryptedPayload string) (*model.Message, bool, error) //nolint:lll // signature mirrors the storage contract
	AddMessageFiles(ctx context.Context, messageID string, fileIDs []string) error
	AddRawMessage(ctx context.Context, msg *model.Message) error
	AddRawMessageOnce(ctx context.Context, msg *model.Message) (bool, error)
	DeleteMessage(ctx context.Context, chatID, messageID, userID string) error
	DeleteRawMessage(ctx context.Context, chatID, messageID string) error
	DeletedMessagesSince(ctx context.Context, chatIDs []string, since time.Time, sinceID string, limit int) (DeltaPage[model.DeletedMessage], error)
	EditMessage(ctx context.Context, chatID, threadID, messageID, userID, newText string, location *model.Location, clearLocation bool, encrypted *bool, encryptedPayload *string) (model.Message, error)                                     //nolint:lll // signature mirrors the storage contract
	EditMessageWithExtras(ctx context.Context, chatID, threadID, messageID, userID, newText string, location *model.Location, clearLocation bool, encrypted *bool, encryptedPayload *string, extras MessageEditExtras) (model.Message, error) //nolint:lll // signature mirrors the storage contract
	EditRawMessage(ctx context.Context, chatID, messageID, text string, editedAt time.Time, location *model.Location, clearLocation bool, encrypted *bool, encryptedPayload *string) error                                                    //nolint:lll // signature mirrors the storage contract
	EditRawMessageAt(ctx context.Context, chatID, messageID, text string, editedAt, updatedAt time.Time, location *model.Location, clearLocation bool, encrypted *bool, encryptedPayload *string) error                                       //nolint:lll // signature mirrors the storage contract
	EditedMessagesSince(ctx context.Context, chatIDs []string, since time.Time, sinceID string, limit int) (DeltaPage[model.Message], error)
	GetMessage(ctx context.Context, chatID, messageID string) (model.Message, error)
	GetMessageByID(ctx context.Context, messageID string) (model.Message, error)
	GetMessageFiles(ctx context.Context, messageID string) ([]model.FileInfo, error)
	GetMessageFilesBatch(ctx context.Context, messageIDs []string) (map[string][]model.FileInfo, error)
	GetMessageFilesForReply(ctx context.Context, messageID string) []model.FileInfo
	GetMessagesByIDs(ctx context.Context, messageIDs []string, chatID string) ([]model.Message, error)
	GetMessagesPaginatedE(ctx context.Context, chatID string, limit int, before string) ([]model.Message, string, bool, error)
	MessagesChangedSince(ctx context.Context, chatIDs []string, since time.Time, sinceID string, limit int) (DeltaPage[model.Message], error)
	PruneDeletedMessages(ctx context.Context, cutoff time.Time) (int64, error)
	SetMessageFiles(ctx context.Context, messageID string, fileIDs []string) error
	SetMessageMentions(ctx context.Context, messageID string, mentions []string) error
	SetMessageReplyMarkup(ctx context.Context, messageID string, markup *model.InlineKeyboardMarkup) error
}

type PinRepository interface {
	GetPinnedMessageIDs(ctx context.Context, chatID string) ([]string, error)
	GetPinnedMessageIDsByChats(ctx context.Context, chatIDs []string) map[string][]string
	GetPinnedMessages(ctx context.Context, chatID string) ([]model.Message, error)
	PinMessage(ctx context.Context, chatID, messageID, userID string) error
	UnpinMessage(ctx context.Context, chatID, messageID string) error
}

type PresenceRepository interface {
	AddConnectionForSession(userID, sessionID string) bool
	IsOnline(userID string) bool
	IsSessionOnline(sessionID string) bool
	LastSeenByUserIDs(ctx context.Context, userIDs []string) map[string]time.Time
	SetPresence(userID string, online bool) bool
}

type PushRepository interface {
	AddPushSubscriptionForSession(ctx context.Context, userID, sessionID, endpoint, p256dh, auth string) (*model.PushSubscription, error)
	AddPushSubscriptionWithSecretForSession(
		ctx context.Context,
		userID, sessionID, endpoint, p256dh, auth, payloadSecret string,
	) (*model.PushSubscription, error)
	GetPushSubscriptionsByUser(ctx context.Context, userID string) ([]model.PushSubscription, error)
	GetPushSubscriptionsByUsers(ctx context.Context, userIDs []string) (map[string][]model.PushSubscription, error)
}

type ReadRepository interface {
	UnreadCountsByChats(ctx context.Context, userID string, chatIDs []string) (map[string]int, error)
	MentionCountsByChats(ctx context.Context, userID string, chatIDs []string) (map[string]int, error)
	GetMessageDeliveryStatuses(ctx context.Context, messageIDs []string, senderID string) (map[string]string, error)
	GetMessageReadStatusesBatch(ctx context.Context, messageIDs []string, userID string) (map[string]string, error)
	GetMessageReadStatusesForSender(ctx context.Context, messageIDs []string, senderID string) (map[string][]string, error)
	MarkChannelMessagesRead(ctx context.Context, chatID string, userID string, watermark time.Time) (map[string]int, error)
	MarkMessagesDelivered(ctx context.Context, messageIDs []string, userID string) error
	MarkMessagesReadAt(ctx context.Context, messageIDs []string, userID string, at time.Time) error
	ReadStatusesChangedSince(ctx context.Context, chatIDs []string, since time.Time, sinceID string, limit int) (DeltaPage[ReadStatusChange], error)
	SetChatLastRead(ctx context.Context, chatID, userID string, at time.Time) error
}

type ReactionRepository interface {
	AddMessageReaction(ctx context.Context, messageID, userID, emoji string) error
	AddMessageReactionAt(ctx context.Context, messageID, userID, emoji string, at time.Time) error
	GetMessageReactionRows(ctx context.Context, messageID string) ([]model.MessageReaction, error)
	GetReactionsForMessages(ctx context.Context, messageIDs []string, viewerID string) (map[string][]model.ReactionSummary, error)
	PruneReactionDeletions(ctx context.Context, before time.Time) (int64, error)
	ReactionAggregatesChangedSince(ctx context.Context, chatIDs []string, since time.Time, sinceID string, limit int) (DeltaPage[ReactionAggregateChange], error) //nolint:lll // signature mirrors the storage contract
	ReactionDeletionsSince(ctx context.Context, chatIDs []string, since time.Time, sinceID string, limit int) (DeltaPage[model.ReactionDeletion], error)
	ReactionsChangedSince(ctx context.Context, chatIDs []string, since time.Time, sinceID string, limit int) (DeltaPage[model.MessageReaction], error)
	RemoveMessageReaction(ctx context.Context, messageID, userID, emoji string) error
	RemoveMessageReactionAt(ctx context.Context, messageID, userID, emoji string, at time.Time) error
}

type ThreadRepository interface {
	CreateThread(ctx context.Context, chatID, parentMessageID, parentText, parentFrom string) (*model.Thread, error)
	GetThread(ctx context.Context, threadID string) (model.Thread, bool)
	GetThreadByParentMessage(ctx context.Context, chatID, parentMessageID string) (model.Thread, bool)
	GetThreadByParentMessageE(ctx context.Context, chatID, parentMessageID string) (model.Thread, error)
	GetThreadE(ctx context.Context, threadID string) (model.Thread, error)
	GetThreadMessagesPaginatedE(ctx context.Context, threadID string, limit int, before string) ([]model.Message, string, bool, error)
	GetThreadsForChat(ctx context.Context, chatID string) []model.Thread
	ThreadMessagesChangedSince(ctx context.Context, chatIDs []string, since time.Time, sinceID string, limit int) (DeltaPage[model.Message], error)
	UpsertRemoteThread(ctx context.Context, thread *model.Thread) (bool, error)
}

//nolint:interfacebloat // Domain contract mirrors the SQLite store surface; split only when a second backend needs narrower interfaces.
type UserRepository interface {
	CreateUser(ctx context.Context, email, username, serverDomain string, tokenExpiry time.Duration) (*model.User, error)
	CreateUserWithSession(ctx context.Context, email, username, displayName, serverDomain, deviceID, deviceName, userAgent string, ttl time.Duration) (*model.User, *model.Session, string, error) //nolint:lll // signature mirrors the storage contract
	GetUserByEmail(ctx context.Context, email string) (*model.User, bool)
	GetUserByEmailE(ctx context.Context, email string) (*model.User, error)
	GetUserByID(ctx context.Context, id string) (*model.User, bool)
	GetUserByIDE(ctx context.Context, id string) (*model.User, error)
	GetUserByUsername(ctx context.Context, username string) (*model.User, bool)
	GetUserByUsernameE(ctx context.Context, username string) (*model.User, error)
	GetKeyBackupE(ctx context.Context, userID string) (string, error)
	GetUserChats(ctx context.Context, userID string) []*model.Chat
	GetUserChatsE(ctx context.Context, userID string) ([]*model.Chat, error)
	GetUserMasterKey(ctx context.Context, userID string) (string, string, int, bool)
	GetUsersByAvatarFileID(ctx context.Context, fileID string) ([]string, error)
	GetUsersByIDs(ctx context.Context, userIDs []string) map[string]string
	GetUsersFullByIDs(ctx context.Context, userIDs []string) map[string]*model.User
	PublicUserByID(ctx context.Context, id string) model.PublicUser
	SearchUsers(ctx context.Context, query, excludeID string) []model.PublicUser
	UpdateUserDisplayName(ctx context.Context, userID, name string) error
}

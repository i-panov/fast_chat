// FileKey wraps the per-file encryption key together with the nonce used for
// the streaming cipher. It is sealed to each recipient's public key and stored
// inside the message's encrypted content.
export interface FileKey {
	nonce: string; // base64, 24 bytes for XChaCha20
	key: string; // base64, 32 bytes
}

export interface BlockedUser {
	id: string;
	nick: string;
	online?: boolean;
	avatarUrl?: string;
}

export interface User {
	id: string;
	username?: string;
	nick: string;
	email?: string;
	online: boolean;
	avatarUrl?: string;
	displayName?: string;
	isBot?: boolean;
	isAdmin?: boolean;
}

export type ChatRole = "owner" | "admin" | "member" | "subscriber";

export interface ChatInvite {
	token: string;
	chatId: string;
	createdBy: string;
	createdAt: string;
	expiresAt?: string | null;
	maxUses?: number | null;
	uses: number;
	revokedAt?: string | null;
}

export interface InvitePreview {
	token: string;
	chatId: string;
	name: string;
	description?: string;
	avatarUrl?: string;
	memberCount: number;
	expiresAt?: string | null;
}

export interface ChannelSearchResult {
	chatId: string;
	name: string;
	description?: string;
	username: string;
	domain?: string;
	encryptionMode?: "server" | "e2ee";
	memberCount: number;
	federated: boolean;
	subscribed: boolean;
}

export interface MemberInfo {
	id: string;
	username?: string;
	nick: string;
	displayName?: string;
	isBot?: boolean;
	online?: boolean;
	avatarUrl?: string;
	// role is the member's standing in the chat. A channel labels its admins
	// and seals the post author to them, so the client needs it per member.
	role?: ChatRole;
	// lastSeenAt is the newest session activity of a private-chat peer. It
	// is absent for groups, bots and peers without a retained session.
	lastSeenAt?: string;
}

export type ChatLastMessageKind =
	"text" | "photo" | "video" | "audio" | "file" | "location" | "unknown";

// ChatLastMessage is the preview the server puts on a chat row. The text is
// absent for E2EE chats: the client resolves it from the local decrypted
// history by id.
export interface ChatLastMessage {
	id: string;
	fromId: string;
	createdAt: string;
	encrypted: boolean;
	kind: ChatLastMessageKind;
	text?: string;
}

export interface Chat {
	id: string;
	type: "private" | "group" | "self" | "channel";
	name: string;
	ownerId: string;
	avatarUrl?: string;
	pinnedMessageIds?: string[];
	members: MemberInfo[];
	botId?: string;
	isBotChat?: boolean;
	botEncryptionMode?: "server" | "e2ee";
	// Channel fields. encryptionMode is "server" for a public channel and
	// "e2ee" for a private one; myRole decides whether the composer shows.
	description?: string;
	encryptionMode?: "server" | "e2ee";
	username?: string;
	myRole?: ChatRole;
	createdAt: string;
	lastMessage?: ChatLastMessage;
	unreadCount?: number;
	mentionCount?: number;
	pinnedAt?: string | null;
	// Set while a group call is running, including for a page load that
	// missed the start event.
	activeGroupCall?: GroupCall;
	// hostedRemotely marks a replica chat; my server is not its owner.
	hostedRemotely?: boolean;
}

export interface ReactionSummary {
	emoji: string;
	count: number;
	me?: boolean;
}

export interface ReplyToInfo {
	messageId: string;
	text: string;
	fromNick: string;
	files?: FileInfo[];
	location?: Location;
}

export interface Location {
	lat: number;
	lng: number;
}

export interface FileInfo {
	id: string;
	mimeType: string;
	size: number;
	originalName: string;
	fileType: "photo" | "video" | "audio" | "file";
	url: string;
	// hash is the SHA-256 hex digest of the plaintext file content. Used to
	// look up decryption keys (keys are indexed by hash, not file ID).
	hash?: string;
}

// LargeFileThreshold is the size above which the UI should ask the user
// whether to encrypt the file. Encrypting very large files is CPU-intensive
// and slow, so for media like movies/games the user may prefer to send them
// unencrypted.
export const LargeFileThreshold = 500 * 1024 * 1024; // 500 MiB

export type MessageStatus = "sent" | "queued" | "failed";

export type MessageDeliveryStatus = "sent" | "delivered" | "read";

export interface InlineKeyboardButton {
	text: string;
	callback_data?: string;
	url?: string;
}

export interface InlineKeyboardMarkup {
	inline_keyboard: InlineKeyboardButton[][];
}

export interface ContactAlias {
	ownerId: string;
	contactId: string;
	// ciphertext is a client-sealed blob; the server cannot read the alias.
	ciphertext: string;
	updatedAt: string;
}

export interface GroupCall {
	id: string;
	chatId: string;
	room: string;
	status: "active" | "ended";
	startedBy: string;
	startedAt: string;
	endedAt?: string;
	endReason?: string;
	participantCount: number;
	peakParticipants: number;
	rekeyBy?: string;
	participantIds?: string[];
}

// GroupCallEnvelopes is opaque to the server: one sealed key per device. The
// client knows the concrete shape, the transport only checks that it is an
// array, so the type stays open here.
export type GroupCallEnvelopes = unknown[];

export interface GroupCallKeyEvent {
	callId: string;
	version: number;
	envelopes: GroupCallEnvelopes;
}

// ChannelKeyEnvelope is the opaque sealed copy of the channel private key for
// one admin. Subscribers never receive it.
export interface ChannelKeyEnvelope {
	keyId: string;
	keyVersion: number;
	box: string;
}

// ChannelKeyInfo is one E2EE channel key version. Subscribers receive only the
// public signing/encryption keys; admins also receive the sealed envelopes.
export interface ChannelKeyInfo {
	chatId: string;
	version: number;
	signPublicKey: string;
	boxPublicKey: string;
	envelopes?: ChannelKeyEnvelope[];
	createdBy: string;
	publisherKey?: string;
	publisherIdentityKey?: string;
	publisherIdentitySig?: string;
	createdAt: string;
}

export interface IdentityChangeInfo {
	fromId: string;
	// own is set when another device of this account replaced the identity;
	// such a change cannot be trusted from a peer confirmation banner.
	own: boolean;
	pinnedIdentityKey: string;
	receivedIdentityKey: string;
}

export interface Message {
	id: string;
	chatId: string;
	// threadId is set on the messages of a thread. The chat of such a
	// message is the real chat, so the thread is what says where the
	// message belongs.
	threadId?: string;
	fromId: string;
	fromNick: string;
	text: string;
	// System cards are messages too: the group-call card carries kind and the
	// id of its call, and the transport embeds the current call view.
	kind?: "text" | "group_call";
	callId?: string;
	groupCall?: GroupCall;
	encrypted?: boolean;
	encryptedPayload?: string;
	// channelAuthorId is the verified author of an anonymous channel post. It is
	// present only when this account is a channel admin and could open the
	// author envelope; subscribers never see it.
	channelAuthorId?: string;
	// Set when the client could not decrypt this message (missing key,
	// changed key, or envelope mismatch). The UI renders it distinctly.
	undecryptable?: boolean;
	// identity-changed marks a peer identity that needs explicit confirmation;
	// own-identity-changed means another device of this account replaced it;
	// signature-invalid is a forged identity signature; old-key is a message
	// encrypted with a retired key after rotation; channel-post-unverified
	// means the post key does not match the published channel key version.
	undecryptableReason?:
		| "identity-changed"
		| "own-identity-changed"
		| "signature-invalid"
		| "old-key"
		| "channel-post-unverified";
	// channelAuthorUnverified marks an admin's view of an anonymous channel
	// post whose author envelope is missing or invalid.
	channelAuthorUnverified?: boolean;
	// identityChange carries the pinned and received identities for the
	// confirmation banner. Only set together with "identity-changed".
	identityChange?: IdentityChangeInfo;
	// senderIdentityKey is the verified signing identity from a decrypted v3
	// payload. It is client-only and used to render a persistent key-change
	// notice in the timeline after the new identity is trusted.
	senderIdentityKey?: string;
	// fileKeys maps file ID to its decryption key for encrypted files.
	// Populated during decryption. Absent for plaintext messages.
	fileKeys?: Record<string, FileKey>;
	// viewCount is the channel post view counter; readBy is not used for channels.
	viewCount?: number;
	createdAt: string;
	editedAt?: string;
	replyTo?: ReplyToInfo;
	files?: FileInfo[];
	location?: Location;
	reactions?: ReactionSummary[];
	replyMarkup?: InlineKeyboardMarkup;
	// mentions are member ids named in the message; ids only, so servers can
	// raise mention badges and pushes without reading encrypted text.
	mentions?: string[];
	status?: MessageStatus;
	deliveryStatus?: MessageDeliveryStatus;
	readBy?: string[];
}

export interface Thread {
	id: string;
	chatId: string;
	parentMessageId: string;
	parentMessageText: string;
	parentMessageFrom: string;
	createdAt: string;
	messageCount: number;
}

export interface AppConfig {
	/** -1 = forbidden, 0 = unlimited, positive = window in seconds. */
	messageEditTTL: number;
	/** -1 = forbidden, 0 = unlimited, positive = window in seconds. */
	messageDeleteTTL: number;
	maxFileBytes?: number;
	// livekitEnabled is false when the server has no SFU: the UI disables
	// the group-call buttons instead of failing after the click.
	livekitEnabled?: boolean;
	version?: string;
	commit?: string;
	// Monotonic build counters (backend/VERSION, frontend/VERSION): plain
	// integer strings the client compares numerically ("dev" or anything
	// unparsable means unknown and disables the version-based prompt).
	buildNumber?: string;
	webClientVersion?: string;
}

export interface DeviceInfo {
	deviceId: string;
	deviceName: string;
}

export interface SessionInfo {
	id: string;
	deviceId: string;
	deviceName: string;
	userAgent?: string;
	createdAt: string;
	lastSeenAt: string;
	expiresAt: string;
	current: boolean;
}

export interface SessionsResponse {
	currentSessionId: string;
	sessions: SessionInfo[];
}

interface VerifyCodeExisting {
	isNew: false;
	user: User;
	token: string;
	expiresAt: string;
	sessionId?: string;
	deviceId?: string;
}

interface VerifyCodeNew {
	isNew: true;
	setupToken: string;
}

export type VerifyCodeResult = VerifyCodeExisting | VerifyCodeNew;

export type CreateChatOptions =
	| {
			type: "private";
			withUserId: string;
			withUserIsBot?: boolean;
			intentId?: string;
	  }
	| { type: "group"; name: string; memberIds: string[]; intentId?: string }
	| {
			type: "channel";
			name: string;
			description?: string;
			encryptionMode: "server" | "e2ee";
			username?: string;
	  };

export interface EditMessageOptions {
	clearLocation?: boolean;
}

export interface TypingPayload {
	chatId: string;
	userId: string;
	nick: string;
}

interface SyncDeletedMessage {
	chatId: string;
	messageId: string;
	deletedAt: string;
}

interface SyncDeletedChat {
	chatId: string;
	deletedAt: string;
}

// ReactionUpdate is one recomputed server aggregate: the authoritative
// REPLACE for the reactions of a message, not a tombstone or a diff.
export interface ReactionUpdate {
	messageId: string;
	chatId: string;
	reactions: ReactionSummary[];
	// updatedAt is the aggregate instant (max of add/remove); informational
	// for the client, whose merge is an authoritative replace.
	updatedAt?: string;
}

// ReadUpdate is one read receipt: userId read messageId at readAt. The
// client merges it as an idempotent append into the readBy list; receipts
// are monotonic, so there is nothing to remove.
export interface ReadUpdate {
	messageId: string;
	chatId: string;
	userId: string;
	status: string;
	readAt: string;
}

// CallState is the state of a call: it rings, it is answered, or it is over.
type CallState = "ringing" | "active" | "ended";

// CallRole tells which side of a call the user is on. The two sides report
// the end of a call differently.
export type CallRole = "caller" | "callee";

// CallInfo is the call of the user: the one it is in, or the last one.
export interface CallInfo {
	callId: string;
	chatId?: string;
	peer: string;
	state: CallState;
	role: CallRole;
	reason?: string;
	endedAt?: string;
	offer?: string;
	answer?: string;
	fromIdentityKey?: string;
	offerSignature?: string;
	answerSignature?: string;
}

// CallProof is the sender's identity public key and its Ed25519 signature
// over the call SDP. The server only relays it; the peer verifies the
// signature against the pinned account identity before applying the SDP.
export interface CallProof {
	identityKey: string;
	signature: string;
}

// ICEConfig lists the servers a browser may use to reach its peer. The TURN
// credentials reach every authorized client, so the configuration is only
// served to them.
export interface ICEConfig {
	stun: string[];
	turn: { urls: string[]; username: string; credential: string }[];
}

// CallIncomingPayload is the payload of a call_incoming event. In a
// federated call the owner attaches its own servers, so the callee can reach
// the caller through both relays.
export interface CallIncomingPayload {
	callId: string;
	chatId: string;
	offer: string;
	from: { id: string; nick: string };
	iceServers?: ICEConfig;
	federated?: boolean;
	owner?: string;
	fromIdentityKey?: string;
	offerSignature?: string;
}

// CallAcceptedPayload is the payload of a call_accepted event. In a
// federated call the accepting side attaches its own servers, so the caller
// learns the relay of the peer.
export interface CallAcceptedPayload {
	callId: string;
	answer?: string;
	iceServers?: ICEConfig;
	fromId?: string;
	fromIdentityKey?: string;
	answerSignature?: string;
}

export interface SyncResponse {
	serverNow: string;
	chats: Chat[];
	deletedChats: SyncDeletedChat[];
	messages: Message[];
	// threadMessages are the messages of the threads of the chats. They are
	// delivered apart from the chat messages: they live in their own store.
	threadMessages?: Message[];
	deletedMessages: SyncDeletedMessage[];
	// reactionUpdates carry the recomputed server aggregates changed since
	// `since`; each entry REPLACES the local reactions of its message.
	reactionUpdates?: ReactionUpdate[];
	// readUpdates carry the read receipts changed since `since`; each entry
	// appends its userId to the readBy list of its message.
	readUpdates?: ReadUpdate[];
	onlineStatus?: Record<string, boolean>;
	// contactAliases is the complete encrypted alias map of the account.
	contactAliases?: ContactAlias[];
	// nextSince continues the delta when a list hit the server page limit
	// (absent when the delta is complete); nextSinceId is its id
	// tiebreaker. Overlapping redelivery across pages is idempotent
	// downstream.
	nextSince?: string;
	nextSinceId?: string;
}

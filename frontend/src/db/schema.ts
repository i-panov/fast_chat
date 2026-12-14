import type { DBSchema, IDBPTransaction } from "idb";
import type {
	Chat,
	FileInfo,
	GroupCall,
	Location,
	MessageDeliveryStatus,
	MessageStatus,
	ReactionSummary,
	ReplyToInfo,
	Thread,
} from "../types/api.ts";

export interface StoredChat extends Chat {
	_updatedAt: string;
}

export interface StoredMessage {
	id: string;
	chatId: string;
	fromId: string;
	fromNick: string;
	text: string;
	kind?: "text" | "group_call";
	callId?: string;
	groupCall?: GroupCall;
	encrypted?: boolean;
	encryptedPayload?: string;
	createdAt: string;
	editedAt?: string;
	replyTo?: ReplyToInfo;
	files?: FileInfo[];
	location?: Location;
	reactions?: ReactionSummary[];
	viewCount?: number;
	status: MessageStatus | "deleted";
	deliveryStatus?: MessageDeliveryStatus;
	readBy?: string[];
	_updatedAt: string;
}

export interface StoredThread extends Thread {
	_updatedAt: string;
}

export interface StoredThreadMessage {
	id: string;
	threadId: string;
	chatId: string;
	fromId: string;
	fromNick: string;
	text: string;
	kind?: "text" | "group_call";
	callId?: string;
	groupCall?: GroupCall;
	encrypted?: boolean;
	encryptedPayload?: string;
	createdAt: string;
	editedAt?: string;
	replyTo?: ReplyToInfo;
	files?: FileInfo[];
	location?: Location;
	reactions?: ReactionSummary[];
	viewCount?: number;
	status: MessageStatus | "deleted";
	deliveryStatus?: MessageDeliveryStatus;
	readBy?: string[];
	_updatedAt: string;
}

export interface OutboxOpSend {
	kind: "send";
	opId: string;
	status?: "pending" | "failed";
	chatId: string;
	msgId: string;
	text: string;
	encrypted?: boolean;
	encryptedPayload?: string;
	replyToId?: string;
	pendingFileClientIds: string[];
	fileHashes?: string[];
	location?: { lat: number; lng: number };
	// uploadedFileIds persists successfully uploaded file IDs so a retry
	// after a crash does not re-upload the same blobs (server orphans).
	uploadedFileIds?: string[];
	createdAt: string;
	attempts: number;
	threadId?: string;
}

export interface OutboxOpEdit {
	kind: "edit";
	opId: string;
	status?: "pending" | "failed";
	chatId: string;
	messageId: string;
	text: string;
	encrypted?: boolean;
	encryptedPayload?: string;
	pendingFileClientIds: string[];
	fileHashes?: string[];
	keptFileIds: string[];
	filesToRemove: string[];
	clearLocation?: boolean;
	clientEditedAt: string;
	// uploadedFileIds persists successfully uploaded file IDs so a retry
	// after a crash does not re-upload the same blobs (server orphans).
	uploadedFileIds?: string[];
	createdAt: string;
	attempts: number;
	threadId?: string;
}

export interface OutboxOpDelete {
	kind: "delete";
	opId: string;
	status?: "pending" | "failed";
	chatId: string;
	messageId: string;
	createdAt: string;
	attempts: number;
	threadId?: string;
}

interface OutboxOpReaction {
	kind: "reaction";
	opId: string;
	status?: "pending" | "failed";
	chatId: string;
	messageId: string;
	emoji: string;
	action: "add" | "remove";
	previousReactions?: ReactionSummary[];
	threadId?: string;
	createdAt: string;
	attempts: number;
}

export interface OutboxOpPin {
	kind: "pin";
	opId: string;
	status?: "pending" | "failed";
	chatId: string;
	messageId: string;
	pinned: boolean;
	previousPinned?: boolean;
	createdAt: string;
	attempts: number;
}

// Chat-management outbox ops (offline-first task B1). Unlike createChat (the
// server mints the id) these target an existing chat, so no id reconcile is
// needed: the chat id is the natural key. previousName/previousMembers let
// the runner revert the optimistic row when the server terminally rejects
// the op (400/403); a 404 drops the op as success (mirror runDelete).
export interface OutboxOpChatPin {
	kind: "chatPin";
	opId: string;
	status?: "pending" | "failed";
	chatId: string;
	pinned: boolean;
	previousPinnedAt: string | null;
	createdAt: string;
	attempts: number;
}

export interface OutboxOpChatRename {
	kind: "chatRename";
	opId: string;
	status?: "pending" | "failed";
	chatId: string;
	name: string;
	previousName?: string;
	createdAt: string;
	attempts: number;
}

export interface OutboxOpChatMemberAdd {
	kind: "chatMemberAdd";
	opId: string;
	status?: "pending" | "failed";
	chatId: string;
	userId: string;
	createdAt: string;
	attempts: number;
}

export interface OutboxOpChatMemberRemove {
	kind: "chatMemberRemove";
	opId: string;
	status?: "pending" | "failed";
	chatId: string;
	userId: string;
	createdAt: string;
	attempts: number;
}

export interface OutboxOpChatDelete {
	kind: "chatDelete";
	opId: string;
	status?: "pending" | "failed";
	chatId: string;
	createdAt: string;
	attempts: number;
}

// threadCreate replays to a deterministic id: the server derives the thread
// id from the parent message, so the optimistic row upserted at enqueue time
// (id = parentMessageId) is exactly what the 409-adopt path returns.
export interface OutboxOpThreadCreate {
	kind: "threadCreate";
	opId: string;
	status?: "pending" | "failed";
	chatId: string;
	parentMessageId: string;
	createdAt: string;
	attempts: number;
}

interface OutboxOpRead {
	kind: "read";
	opId: string;
	status?: "pending" | "failed";
	chatId: string;
	messageIds: string[];
	createdAt: string;
	attempts: number;
}

export type OutboxOp =
	| OutboxOpSend
	| OutboxOpEdit
	| OutboxOpDelete
	| OutboxOpReaction
	| OutboxOpPin
	| OutboxOpChatPin
	| OutboxOpChatRename
	| OutboxOpChatMemberAdd
	| OutboxOpChatMemberRemove
	| OutboxOpChatDelete
	| OutboxOpThreadCreate
	| OutboxOpRead;

export interface PendingBlob {
	id: string;
	blob: Blob;
	name: string;
	mimeType: string;
	size: number;
	// plaintextHash is the SHA-256 hex digest of the original (pre-encryption)
	// file content. Required for encrypted uploads so the server can
	// deduplicate without seeing the plaintext.
	plaintextHash?: string;
	// encrypted indicates whether the blob content is encrypted. When false,
	// the blob is plaintext and the server computes its own hash for dedup.
	// When true (or omitted for backward compat), the blob is ciphertext and
	// the client-provided hash must be used.
	encrypted?: boolean;
}

export interface CachedFile {
	url: string;
	blob: Blob;
	mimeType: string;
	cachedAt: number;
	lastAccessedAt?: number;
	size: number;
}

// The decrypted attachment is kept as bytes, not as a Blob: the value has to
// survive the structured clone of IndexedDB in every browser (and in the test
// environment), while the Blob is rebuilt by the reader.
export interface DecryptedFile {
	key: string;
	bytes: ArrayBuffer;
	mimeType: string;
	cachedAt: number;
	lastAccessedAt?: number;
	size: number;
}

interface MetaEntry {
	key: string;
	value: unknown;
}

export const DB_NAME = "fast_chat";
export const DB_VERSION = 4;

// OptimisticTx is the shared transaction scope for atomic optimistic writes:
// the message row (main or thread store), the staged blobs and the outbox op
// commit together, so a crash can never leave a half-send behind. Repos expose
// *InTx variants taking this type; their existing methods keep working by
// opening their own single-store transactions. The threads store joins the
// scope for thread sends (the reply counter bumps in the same commit).
export type OptimisticStoreName =
	| "messages"
	| "threadMessages"
	| "threads"
	| "pendingBlobs"
	| "outbox";
export type OptimisticTx = IDBPTransaction<
	FCSchema,
	OptimisticStoreName[],
	"readwrite"
>;

export interface FCSchema extends DBSchema {
	chats: {
		key: string;
		value: StoredChat;
		indexes: { _updatedAt: string };
	};
	messages: {
		key: string;
		value: StoredMessage;
		indexes: { chatId: string; _updatedAt: string; status: string };
	};
	threads: {
		key: string;
		value: StoredThread;
		indexes: { chatId: string; _updatedAt: string };
	};
	threadMessages: {
		key: string;
		value: StoredThreadMessage;
		indexes: { threadId: string; chatId: string; _updatedAt: string };
	};
	outbox: {
		key: string;
		value: OutboxOp;
		indexes: { createdAt: string };
	};
	pendingBlobs: {
		key: string;
		value: PendingBlob;
	};
	fileCache: {
		key: string;
		value: CachedFile;
		indexes: { cachedAt: number };
	};
	decryptedFiles: {
		key: string;
		value: DecryptedFile;
		indexes: { cachedAt: number };
	};
	meta: {
		key: string;
		value: MetaEntry;
	};
}

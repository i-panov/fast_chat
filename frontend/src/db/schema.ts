import type { DBSchema } from "idb";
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

interface OutboxOpDelete {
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

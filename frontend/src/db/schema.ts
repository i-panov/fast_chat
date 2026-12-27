import type {
	OptimisticStoreName,
	OutboxOp,
	PendingBlob,
	StoredChat,
	StoredMessage,
	StoredThread,
	StoredThreadMessage,
} from "@fastchat/shared/types/storage";
import type { DBSchema, IDBPTransaction } from "idb";

export type {
	OptimisticStoreName,
	OutboxOp,
	OutboxOpChatDelete,
	OutboxOpChatMemberAdd,
	OutboxOpChatMemberRemove,
	OutboxOpChatPin,
	OutboxOpChatRename,
	OutboxOpDelete,
	OutboxOpEdit,
	OutboxOpPin,
	OutboxOpReaction,
	OutboxOpRead,
	OutboxOpSend,
	OutboxOpThreadCreate,
	PendingBlob,
	StoredChat,
	StoredMessage,
	StoredThread,
	StoredThreadMessage,
} from "@fastchat/shared/types/storage";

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
export const DB_VERSION = 5;

// Composite identities: the server allows the same message id in different
// chats/threads, so a global id key let one participant overwrite another
// chat's cached row. Keep the key shape in one place.
export type MessageKey = [string, string];
export function messageKey(chatId: string, id: string): MessageKey {
	return [chatId, id];
}
export function threadMessageKey(threadId: string, id: string): MessageKey {
	return [threadId, id];
}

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
		key: MessageKey;
		value: StoredMessage;
		indexes: {
			chatId: string;
			id: string;
			_updatedAt: string;
			status: string;
		};
	};
	threads: {
		key: string;
		value: StoredThread;
		indexes: { chatId: string; _updatedAt: string };
	};
	threadMessages: {
		key: MessageKey;
		value: StoredThreadMessage;
		indexes: {
			threadId: string;
			chatId: string;
			id: string;
			_updatedAt: string;
		};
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

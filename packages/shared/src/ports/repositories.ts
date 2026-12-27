import type { Chat, Message, ReactionSummary, Thread } from "../types/api.ts";
import type {
	OptimisticStoreName,
	OutboxOp,
	PendingBlob,
	StoredChat,
	StoredMessage,
	StoredStatus,
	StoredThread,
	StoredThreadMessage,
	StoredThreadStatus,
} from "../types/storage.ts";

export interface ChatsRepoPort {
	getAll(): Promise<StoredChat[]>;
	getById(id: string): Promise<StoredChat | undefined>;
	upsert(chat: Chat): Promise<void>;
	upsertMany(chats: Chat[]): Promise<void>;
	mergeServerChat(chat: Chat): Promise<void>;
	setPinnedAt(id: string, pinnedAt: string | null): Promise<void>;
	/**
	 * Point update of the pinned message list in one transaction; hosts that
	 * do not implement it fall back to read-modify-write in the facade.
	 */
	setPinnedMessageIds?(id: string, pinnedMessageIds: string[]): Promise<void>;
	setUnread(id: string, unreadCount: number): Promise<void>;
	setName(id: string, name: string): Promise<void>;
	setMembers(id: string, members: StoredChat["members"]): Promise<void>;
	setAvatarUrl(id: string, avatarUrl: string | undefined): Promise<void>;
	remove(id: string): Promise<void>;
	removeMany(ids: string[]): Promise<void>;
	updateMemberStatus(
		userId: string,
		online: boolean,
		lastSeenAt?: string,
	): Promise<void>;
	updateMemberProfile(userId: string, displayName: string): Promise<void>;
}

export interface MessagesRepoPort {
	getByChat(chatId: string): Promise<StoredMessage[]>;
	/** Newest `limit` messages of a chat, ascending (for first paint). */
	getWindowByChat(chatId: string, limit: number): Promise<StoredMessage[]>;
	/** Messages strictly older than the cursor, ascending. */
	getOlderByChat(
		chatId: string,
		beforeCreatedAt: string,
		beforeId: string,
		limit: number,
	): Promise<StoredMessage[]>;
	getAll(): Promise<StoredMessage[]>;
	getById(
		chatId: string,
		messageId: string,
	): Promise<StoredMessage | undefined>;
	getByIdAny(
		messageId: string,
		chatId?: string,
	): Promise<StoredMessage | undefined>;
	upsert(message: Message, status?: StoredStatus): Promise<void>;
	updateReactions(
		chatId: string,
		messageId: string,
		reactions: Message["reactions"],
	): Promise<void>;
	upsertMany(messages: Message[], status?: StoredStatus): Promise<void>;
	applyDelete(chatId: string, messageId: string): Promise<void>;
	remove(chatId: string, messageId: string): Promise<void>;
	markStatus(
		chatId: string,
		messageId: string,
		status: StoredStatus,
	): Promise<void>;
	removeByChat(chatId: string): Promise<void>;
	getPending(): Promise<StoredMessage[]>;
	updateDeliveryStatus(
		messageId: string,
		status: StoredMessage["deliveryStatus"],
		readBy?: string[],
		chatId?: string,
	): Promise<void>;
	updateViewCount(
		messageId: string,
		viewCount: number,
		chatId?: string,
	): Promise<void>;
	markAsRead(messageIds: string[], chatId?: string): Promise<void>;
	getReadMessageIds(): Promise<string[]>;
}

export interface ThreadMessagesRepoPort {
	removeByChat(chatId: string): Promise<void>;
	getByThread(threadId: string): Promise<StoredThreadMessage[]>;
	getById(
		threadId: string,
		messageId: string,
	): Promise<StoredThreadMessage | undefined>;
	getByIdAny(
		messageId: string,
		chatId?: string,
	): Promise<StoredThreadMessage | undefined>;
	upsert(
		message: Message,
		threadId: string,
		status?: StoredThreadStatus,
	): Promise<void>;
	updateReactions(
		threadId: string,
		messageId: string,
		reactions: Message["reactions"],
	): Promise<void>;
	upsertMany(
		messages: Message[],
		threadId: string,
		status?: StoredThreadStatus,
	): Promise<void>;
	applyDelete(threadId: string, messageId: string): Promise<void>;
	remove(threadId: string, messageId: string): Promise<void>;
	markStatus(
		threadId: string,
		messageId: string,
		status: StoredThreadStatus,
	): Promise<void>;
	updateDeliveryStatus(
		messageId: string,
		status: StoredThreadMessage["deliveryStatus"],
		readBy?: string[],
		chatId?: string,
	): Promise<void>;
	updateViewCount(
		messageId: string,
		viewCount: number,
		chatId?: string,
	): Promise<void>;
	markAsRead(messageIds: string[], chatId?: string): Promise<void>;
}

export interface ThreadsRepoPort {
	getAll(): Promise<StoredThread[]>;
	getByChat(chatId: string): Promise<StoredThread[]>;
	getById(id: string): Promise<StoredThread | undefined>;
	upsert(thread: Thread): Promise<void>;
	upsertMany(threads: Thread[]): Promise<void>;
	bumpMessageCount(id: string, delta: number): Promise<void>;
	remove(id: string): Promise<void>;
	removeByChat(chatId: string): Promise<void>;
}

export interface OutboxRepoPort {
	list(): Promise<OutboxOp[]>;
	enqueue(op: OutboxOp): Promise<void>;
	remove(opId: string): Promise<void>;
	update(op: OutboxOp): Promise<void>;
	removeByChat(chatId: string): Promise<void>;
	count(): Promise<number>;
}

export interface PendingBlobsRepoPort {
	put(blob: PendingBlob): Promise<void>;
	get(id: string): Promise<PendingBlob | undefined>;
	delete(id: string): Promise<void>;
	deleteMany(ids: string[]): Promise<void>;
	listIds(): Promise<string[]>;
}

// Atomic optimistic-write scope. The host wraps a real readwrite
// transaction (IndexedDB) or SQL transaction (mobile); shared code only
// orchestrates the domain steps inside it.
export interface OptimisticTxPort {
	upsertMessage(
		message: Message,
		status: StoredStatus,
	): Promise<StoredMessage | undefined>;
	upsertThreadMessage(
		message: Message,
		threadId: string,
		status: StoredThreadStatus,
	): Promise<StoredThreadMessage | undefined>;
	bumpThreadCount(threadId: string, delta: number): Promise<void>;
	putPendingBlobs(blobs: PendingBlob[]): Promise<void>;
	enqueueOutbox(op: OutboxOp): Promise<void>;
	applyDeleteMessage(
		chatId: string,
		messageId: string,
	): Promise<StoredMessage["files"]>;
	applyDeleteThreadMessage(
		threadId: string,
		messageId: string,
	): Promise<StoredThreadMessage["files"]>;
	removeMessage(
		chatId: string,
		messageId: string,
	): Promise<StoredMessage["files"]>;
	removeThreadMessage(
		threadId: string,
		messageId: string,
	): Promise<StoredThreadMessage["files"]>;
	removeOutbox(opId: string): Promise<void>;
	deletePendingBlobs(ids: string[]): Promise<void>;
}

export type { OptimisticStoreName, ReactionSummary };

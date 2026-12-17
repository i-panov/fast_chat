import type {
	ChatsRepoPort,
	MessagesRepoPort,
	OutboxRepoPort,
	PendingBlobsRepoPort,
	ThreadMessagesRepoPort,
	ThreadsRepoPort,
} from "./ports/repositories.ts";
import { getStorage } from "./runtime.ts";

// Same call sites as the old web repositories; the host supplies the real
// implementation (IndexedDB on web, SQLite in the mobile client).
export const chatsRepo: ChatsRepoPort = {
	getAll: () => getStorage().chats.getAll(),
	getById: (id) => getStorage().chats.getById(id),
	upsert: (chat) => getStorage().chats.upsert(chat),
	upsertMany: (chats) => getStorage().chats.upsertMany(chats),
	mergeServerChat: (chat) => getStorage().chats.mergeServerChat(chat),
	setPinnedAt: (id, pinnedAt) => getStorage().chats.setPinnedAt(id, pinnedAt),
	setUnread: (id, count) => getStorage().chats.setUnread(id, count),
	setName: (id, name) => getStorage().chats.setName(id, name),
	setMembers: (id, members) => getStorage().chats.setMembers(id, members),
	setAvatarUrl: (id, avatarUrl) =>
		getStorage().chats.setAvatarUrl(id, avatarUrl),
	remove: (id) => getStorage().chats.remove(id),
	removeMany: (ids) => getStorage().chats.removeMany(ids),
	updateMemberStatus: (userId, online, lastSeenAt) =>
		getStorage().chats.updateMemberStatus(userId, online, lastSeenAt),
	updateMemberProfile: (userId, displayName) =>
		getStorage().chats.updateMemberProfile(userId, displayName),
};

export const messagesRepo: MessagesRepoPort = {
	getByChat: (chatId) => getStorage().messages.getByChat(chatId),
	getWindowByChat: (chatId, limit) =>
		getStorage().messages.getWindowByChat(chatId, limit),
	getOlderByChat: (chatId, beforeCreatedAt, beforeId, limit) =>
		getStorage().messages.getOlderByChat(
			chatId,
			beforeCreatedAt,
			beforeId,
			limit,
		),
	getAll: () => getStorage().messages.getAll(),
	getById: (chatId, messageId) =>
		getStorage().messages.getById(chatId, messageId),
	getByIdAny: (messageId) => getStorage().messages.getByIdAny(messageId),
	upsert: (message, status) => getStorage().messages.upsert(message, status),
	updateReactions: (chatId, messageId, reactions) =>
		getStorage().messages.updateReactions(chatId, messageId, reactions),
	upsertMany: (messages, status) =>
		getStorage().messages.upsertMany(messages, status),
	applyDelete: (chatId, messageId) =>
		getStorage().messages.applyDelete(chatId, messageId),
	remove: (chatId, messageId) =>
		getStorage().messages.remove(chatId, messageId),
	markStatus: (chatId, messageId, status) =>
		getStorage().messages.markStatus(chatId, messageId, status),
	removeByChat: (chatId) => getStorage().messages.removeByChat(chatId),
	getPending: () => getStorage().messages.getPending(),
	updateDeliveryStatus: (messageId, status, readBy) =>
		getStorage().messages.updateDeliveryStatus(messageId, status, readBy),
	updateViewCount: (messageId, viewCount) =>
		getStorage().messages.updateViewCount(messageId, viewCount),
	markAsRead: (messageIds) => getStorage().messages.markAsRead(messageIds),
	getReadMessageIds: () => getStorage().messages.getReadMessageIds(),
};

export const threadMessagesRepo: ThreadMessagesRepoPort = {
	removeByChat: (chatId) => getStorage().threadMessages.removeByChat(chatId),
	getByThread: (threadId) => getStorage().threadMessages.getByThread(threadId),
	getById: (threadId, messageId) =>
		getStorage().threadMessages.getById(threadId, messageId),
	getByIdAny: (messageId) => getStorage().threadMessages.getByIdAny(messageId),
	upsert: (message, threadId, status) =>
		getStorage().threadMessages.upsert(message, threadId, status),
	updateReactions: (threadId, messageId, reactions) =>
		getStorage().threadMessages.updateReactions(threadId, messageId, reactions),
	upsertMany: (messages, threadId, status) =>
		getStorage().threadMessages.upsertMany(messages, threadId, status),
	applyDelete: (threadId, messageId) =>
		getStorage().threadMessages.applyDelete(threadId, messageId),
	remove: (threadId, messageId) =>
		getStorage().threadMessages.remove(threadId, messageId),
	markStatus: (threadId, messageId, status) =>
		getStorage().threadMessages.markStatus(threadId, messageId, status),
	updateDeliveryStatus: (messageId, status, readBy) =>
		getStorage().threadMessages.updateDeliveryStatus(messageId, status, readBy),
	updateViewCount: (messageId, viewCount) =>
		getStorage().threadMessages.updateViewCount(messageId, viewCount),
	markAsRead: (messageIds) =>
		getStorage().threadMessages.markAsRead(messageIds),
};

export const threadsRepo: ThreadsRepoPort = {
	getAll: () => getStorage().threads.getAll(),
	getByChat: (chatId) => getStorage().threads.getByChat(chatId),
	getById: (id) => getStorage().threads.getById(id),
	upsert: (thread) => getStorage().threads.upsert(thread),
	upsertMany: (threads) => getStorage().threads.upsertMany(threads),
	bumpMessageCount: (id, delta) =>
		getStorage().threads.bumpMessageCount(id, delta),
	remove: (id) => getStorage().threads.remove(id),
	removeByChat: (chatId) => getStorage().threads.removeByChat(chatId),
};

export const outboxRepo: OutboxRepoPort = {
	list: () => getStorage().outbox.list(),
	enqueue: (op) => getStorage().outbox.enqueue(op),
	remove: (opId) => getStorage().outbox.remove(opId),
	update: (op) => getStorage().outbox.update(op),
	removeByChat: (chatId) => getStorage().outbox.removeByChat(chatId),
	count: () => getStorage().outbox.count(),
};

export const pendingBlobsRepo: PendingBlobsRepoPort = {
	put: (blob) => getStorage().pendingBlobs.put(blob),
	get: (id) => getStorage().pendingBlobs.get(id),
	delete: (id) => getStorage().pendingBlobs.delete(id),
	deleteMany: (ids) => getStorage().pendingBlobs.deleteMany(ids),
	listIds: () => getStorage().pendingBlobs.listIds(),
};

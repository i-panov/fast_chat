/* eslint-disable max-lines, max-lines-per-function, @typescript-eslint/require-await -- in-memory test double mirrors async port methods. */
// biome-ignore-all lint/suspicious/useAwait: async port methods return already-settled values.
import type { OptimisticTxPort } from "../ports/repositories.ts";
import type {
	BackgroundSession,
	MetaRepoPort,
	StoragePort,
} from "../ports/storage.ts";
import type { Chat, Message, ReactionSummary, Thread } from "../types/api.ts";
import type {
	OutboxOp,
	PendingBlob,
	StoredChat,
	StoredMessage,
	StoredStatus,
	StoredThread,
	StoredThreadMessage,
	StoredThreadStatus,
} from "../types/storage.ts";
import { compareChats } from "../utils/chatOrder.ts";
import { compareByCreatedAt } from "../utils/ordering.ts";

interface AccountData {
	chats: Map<string, StoredChat>;
	messages: Map<string, StoredMessage>;
	threadMessages: Map<string, StoredThreadMessage>;
	threads: Map<string, StoredThread>;
	outbox: Map<string, OutboxOp>;
	pendingBlobs: Map<string, PendingBlob>;
	meta: Map<string, unknown>;
}

function emptyAccount(): AccountData {
	return {
		chats: new Map(),
		messages: new Map(),
		threadMessages: new Map(),
		threads: new Map(),
		outbox: new Map(),
		pendingBlobs: new Map(),
		meta: new Map(),
	};
}

function cloneAccount(data: AccountData): AccountData {
	return {
		chats: new Map(data.chats),
		messages: new Map(data.messages),
		threadMessages: new Map(data.threadMessages),
		threads: new Map(data.threads),
		outbox: new Map(data.outbox),
		pendingBlobs: new Map(data.pendingBlobs),
		meta: new Map(data.meta),
	};
}

function messageRow(message: Message, status: StoredStatus): StoredMessage {
	return { ...message, status, _updatedAt: new Date().toISOString() };
}

function cloneValue<T>(value: T): T {
	return value === undefined ? value : structuredClone(value);
}

// In-memory StoragePort used by shared contract tests. It mirrors the
// semantics the web/mobile adapters must guarantee: account scoping, atomic
// readwrite transactions with rollback, and merge operations.
export interface InMemoryStorage extends StoragePort {
	setBackgroundSession(session: BackgroundSession | null): void;
}

export interface InMemoryStorageOptions {
	/** Optional change notifier invoked after merge methods change rows. */
	onChange?: () => void;
}

export function createInMemoryStorage(
	options: InMemoryStorageOptions = {},
): InMemoryStorage {
	const notifyChange = options.onChange ?? (() => {});
	const accounts = new Map<string, AccountData>();
	let activeKey: string | null = null;
	let backgroundSession: BackgroundSession | null = null;

	const keyOf = (key: string | null) => key ?? "";
	const dataFor = (key: string | null) => {
		const id = keyOf(key);
		let data = accounts.get(id);
		if (data === undefined) {
			data = emptyAccount();
			accounts.set(id, data);
		}
		return data;
	};
	const active = () => dataFor(activeKey);

	const upsertMessageRow = (
		data: AccountData,
		message: Message,
		status?: StoredStatus,
	): StoredMessage | undefined => {
		const existing = data.messages.get(message.id);
		const resolved =
			status ??
			(existing?.status === "queued" || existing?.status === "failed"
				? existing.status
				: "sent");
		const viewCount = Math.max(
			existing?.viewCount ?? 0,
			message.viewCount ?? 0,
		);
		data.messages.set(
			message.id,
			cloneValue({
				...messageRow(message, resolved),
				createdAt: existing?.createdAt ?? message.createdAt,
				deliveryStatus:
					existing?.deliveryStatus === "read"
						? "read"
						: (message.deliveryStatus ?? existing?.deliveryStatus),
				readBy:
					existing?.readBy && existing.readBy.length > 0
						? existing.readBy
						: message.readBy,
				viewCount: viewCount > 0 ? viewCount : undefined,
			}),
		);
		return existing;
	};

	const upsertThreadMessageRow = (
		data: AccountData,
		message: Message,
		threadId: string,
		status?: StoredThreadStatus,
	): StoredThreadMessage | undefined => {
		const existing = data.threadMessages.get(message.id);
		const resolved =
			status ??
			(existing?.status === "queued" || existing?.status === "failed"
				? existing.status
				: "sent");
		const readBy =
			(existing?.readBy === undefined || existing.readBy.length === 0) &&
			(message.readBy === undefined || message.readBy.length === 0)
				? message.readBy
				: [
						...new Set([
							...(existing?.readBy ?? []),
							...(message.readBy ?? []),
						]),
					];
		const viewCount = Math.max(
			existing?.viewCount ?? 0,
			message.viewCount ?? 0,
		);
		data.threadMessages.set(
			message.id,
			cloneValue({
				...messageRow(message, resolved),
				threadId,
				createdAt: existing?.createdAt ?? message.createdAt,
				deliveryStatus:
					existing?.deliveryStatus === "read"
						? "read"
						: (message.deliveryStatus ?? existing?.deliveryStatus),
				readBy,
				viewCount: viewCount > 0 ? viewCount : undefined,
			}),
		);
		return existing;
	};

	const meta: MetaRepoPort = {
		async get(key) {
			return cloneValue(active().meta.get(key));
		},
		async getFor(accountKey, key) {
			return cloneValue(dataFor(accountKey).meta.get(key));
		},
		async set(key, value) {
			active().meta.set(key, cloneValue(value));
		},
		async setNoNotify(key, value) {
			active().meta.set(key, cloneValue(value));
		},
		async setNoNotifyFor(accountKey, key, value) {
			dataFor(accountKey).meta.set(key, cloneValue(value));
		},
		async deleteManyFor(accountKey, keys) {
			const store = dataFor(accountKey).meta;
			for (const key of keys) store.delete(key);
		},
		async getLastSyncedAt() {
			const value = active().meta.get("lastSyncedAt");
			return typeof value === "string" ? value : null;
		},
		async setLastSyncedAt(value) {
			active().meta.set("lastSyncedAt", value);
		},
	};

	const chats: StoragePort["chats"] = {
		async getAll() {
			return [...active().chats.values()]
				.sort(compareChats)
				.map((chat) => cloneValue(chat));
		},
		async getById(id) {
			const chat = active().chats.get(id);
			return chat === undefined ? undefined : cloneValue(chat);
		},
		async upsert(chat) {
			active().chats.set(
				chat.id,
				cloneValue({ ...chat, _updatedAt: new Date().toISOString() }),
			);
		},
		async upsertMany(list) {
			for (const chat of list) {
				active().chats.set(
					chat.id,
					cloneValue({ ...chat, _updatedAt: new Date().toISOString() }),
				);
			}
		},
		async mergeServerChat(chat) {
			const existing = active().chats.get(chat.id);
			const merged =
				existing === undefined
					? chat
					: {
							...chat,
							unreadCount:
								chat.unreadCount === undefined || chat.unreadCount === 0
									? existing.unreadCount
									: chat.unreadCount,
							pinnedAt:
								chat.pinnedAt === undefined ? existing.pinnedAt : chat.pinnedAt,
						};
			active().chats.set(
				chat.id,
				cloneValue({ ...merged, _updatedAt: new Date().toISOString() }),
			);
		},
		async setPinnedAt(id, pinnedAt) {
			const existing = active().chats.get(id);
			if (existing === undefined) return;
			active().chats.set(id, {
				...existing,
				pinnedAt,
				_updatedAt: new Date().toISOString(),
			});
		},
		async setPinnedMessageIds(id, pinnedMessageIds) {
			const existing = active().chats.get(id);
			if (existing === undefined) return;
			active().chats.set(id, {
				...existing,
				pinnedMessageIds: [...pinnedMessageIds],
				_updatedAt: new Date().toISOString(),
			});
		},
		async setUnread(id, unreadCount) {
			const existing = active().chats.get(id);
			if (existing === undefined || existing.unreadCount === unreadCount)
				return;
			active().chats.set(id, {
				...existing,
				unreadCount,
				_updatedAt: new Date().toISOString(),
			});
		},
		async setName(id, name) {
			const existing = active().chats.get(id);
			if (existing === undefined) return;
			active().chats.set(id, {
				...existing,
				name,
				_updatedAt: new Date().toISOString(),
			});
		},
		async setMembers(id, members) {
			const existing = active().chats.get(id);
			if (existing === undefined) return;
			active().chats.set(id, {
				...existing,
				members: cloneValue(members),
				_updatedAt: new Date().toISOString(),
			});
		},
		async setAvatarUrl(id, avatarUrl) {
			const existing = active().chats.get(id);
			if (existing === undefined) return;
			active().chats.set(id, {
				...existing,
				avatarUrl,
				_updatedAt: new Date().toISOString(),
			});
		},
		async remove(id) {
			const data = active();
			data.chats.delete(id);
			for (const [mid, m] of data.messages) {
				if (m.chatId === id) data.messages.delete(mid);
			}
			for (const [mid, m] of data.threadMessages) {
				if (m.chatId === id) data.threadMessages.delete(mid);
			}
			for (const [tid, t] of data.threads) {
				if (t.chatId === id) data.threads.delete(tid);
			}
			for (const [opId, op] of data.outbox) {
				if (op.chatId !== id) continue;
				if ("pendingFileClientIds" in op) {
					for (const bid of op.pendingFileClientIds) {
						data.pendingBlobs.delete(bid);
					}
				}
				data.outbox.delete(opId);
			}
		},
		async removeMany(ids) {
			for (const id of ids) await chats.remove(id);
		},
		async updateMemberStatus(userId, online, lastSeenAt) {
			for (const chat of active().chats.values()) {
				const index = chat.members.findIndex((m) => m.id === userId);
				if (index === -1) continue;
				const members = [...chat.members];
				const member = members[index];
				const seen =
					chat.type === "private"
						? online
							? undefined
							: (lastSeenAt ?? member.lastSeenAt)
						: undefined;
				if (member.online === online && member.lastSeenAt === seen) continue;
				members[index] = {
					...member,
					online,
					lastSeenAt: seen,
				};
				active().chats.set(chat.id, {
					...chat,
					members,
					_updatedAt: new Date().toISOString(),
				});
			}
		},
		async updateMemberProfile(userId, displayName) {
			for (const chat of active().chats.values()) {
				const index = chat.members.findIndex((m) => m.id === userId);
				if (index === -1) continue;
				const member = chat.members[index];
				if (member.nick === displayName && member.displayName === displayName) {
					continue;
				}
				const members = [...chat.members];
				members[index] = { ...member, nick: displayName, displayName };
				active().chats.set(chat.id, {
					...chat,
					members,
					_updatedAt: new Date().toISOString(),
				});
			}
		},
	};

	const messages: StoragePort["messages"] = {
		async getByChat(chatId) {
			return [...active().messages.values()]
				.filter((m) => m.chatId === chatId)
				.sort((a, b) =>
					compareByCreatedAt(a.createdAt, b.createdAt, a.id, b.id),
				)
				.map((m) => cloneValue(m));
		},
		async getWindowByChat(chatId, limit) {
			const all = await this.getByChat(chatId);
			return limit <= 0 ? [] : all.slice(-limit);
		},
		async getOlderByChat(chatId, beforeCreatedAt, beforeId, limit) {
			const older = (await this.getByChat(chatId)).filter(
				(m) =>
					m.createdAt < beforeCreatedAt ||
					(m.createdAt === beforeCreatedAt && m.id < beforeId),
			);
			return limit <= 0 ? [] : older.slice(-limit);
		},
		async getAll() {
			return [...active().messages.values()].map((m) => cloneValue(m));
		},
		async getById(chatId, messageId) {
			const row = active().messages.get(messageId);
			return row?.chatId === chatId ? cloneValue(row) : undefined;
		},
		async getByIdAny(messageId, chatId) {
			const row = active().messages.get(messageId);
			if (row === undefined) return;
			if (chatId !== undefined && row.chatId !== chatId) return;
			return cloneValue(row);
		},
		async upsert(message, status) {
			upsertMessageRow(active(), message, status);
		},
		async updateReactions(chatId, messageId, reactions) {
			const row = active().messages.get(messageId);
			if (row === undefined || row.chatId !== chatId) return;
			active().messages.set(messageId, {
				...row,
				reactions: cloneValue(reactions),
				_updatedAt: new Date().toISOString(),
			});
		},
		async upsertMany(list, status = "sent") {
			for (const message of list) await messages.upsert(message, status);
		},
		async applyDelete(chatId, messageId) {
			const row = active().messages.get(messageId);
			if (row === undefined || row.chatId !== chatId) return;
			active().messages.set(messageId, {
				...row,
				status: "deleted",
				files: undefined,
			});
		},
		async remove(chatId, messageId) {
			const row = active().messages.get(messageId);
			if (row?.chatId === chatId) active().messages.delete(messageId);
		},
		async markStatus(chatId, messageId, status) {
			const row = active().messages.get(messageId);
			if (row === undefined || row.chatId !== chatId) return;
			active().messages.set(messageId, { ...row, status });
		},
		async removeByChat(chatId) {
			for (const [id, row] of active().messages) {
				if (row.chatId === chatId) active().messages.delete(id);
			}
		},
		async getPending() {
			return [...active().messages.values()]
				.filter((m) => m.status === "queued")
				.map((m) => cloneValue(m));
		},
		async updateDeliveryStatus(messageId, status, readBy, chatId) {
			const row = active().messages.get(messageId);
			if (row === undefined) return;
			if (chatId !== undefined && row.chatId !== chatId) return;
			active().messages.set(messageId, {
				...row,
				deliveryStatus: status,
				readBy: readBy ?? row.readBy,
				_updatedAt: new Date().toISOString(),
			});
		},
		async updateViewCount(messageId, viewCount, chatId) {
			const row = active().messages.get(messageId);
			if (row === undefined) return;
			if (chatId !== undefined && row.chatId !== chatId) return;
			if ((row.viewCount ?? 0) >= viewCount) return;
			active().messages.set(messageId, {
				...row,
				viewCount,
				_updatedAt: new Date().toISOString(),
			});
		},
		async markAsRead(messageIds, chatId) {
			for (const id of messageIds) {
				const row = active().messages.get(id);
				if (row === undefined) continue;
				if (chatId !== undefined && row.chatId !== chatId) continue;
				active().messages.set(id, {
					...row,
					deliveryStatus: "read",
					_updatedAt: new Date().toISOString(),
				});
			}
		},
		async getReadMessageIds() {
			return [...active().messages.values()]
				.filter((m) => m.deliveryStatus === "read")
				.map((m) => m.id);
		},
	};

	const threadMessages: StoragePort["threadMessages"] = {
		async removeByChat(chatId) {
			for (const [id, row] of active().threadMessages) {
				if (row.chatId === chatId) active().threadMessages.delete(id);
			}
		},
		async getByThread(threadId) {
			return [...active().threadMessages.values()]
				.filter((m) => m.threadId === threadId)
				.sort((a, b) =>
					compareByCreatedAt(a.createdAt, b.createdAt, a.id, b.id),
				)
				.map((m) => cloneValue(m));
		},
		async getById(threadId, messageId) {
			const row = active().threadMessages.get(messageId);
			return row?.threadId === threadId ? cloneValue(row) : undefined;
		},
		async getByIdAny(messageId, chatId) {
			const row = active().threadMessages.get(messageId);
			if (row === undefined) return;
			if (chatId !== undefined && row.chatId !== chatId) return;
			return cloneValue(row);
		},
		async upsert(message, threadId, status) {
			upsertThreadMessageRow(active(), message, threadId, status);
		},
		async updateReactions(threadId, messageId, reactions) {
			const row = active().threadMessages.get(messageId);
			if (row === undefined || row.threadId !== threadId) return;
			active().threadMessages.set(messageId, {
				...row,
				reactions: cloneValue(reactions),
				_updatedAt: new Date().toISOString(),
			});
		},
		async upsertMany(list, threadId, status = "sent") {
			for (const message of list) {
				await threadMessages.upsert(message, threadId, status);
			}
		},
		async applyDelete(threadId, messageId) {
			const row = active().threadMessages.get(messageId);
			if (row === undefined || row.threadId !== threadId) return;
			active().threadMessages.set(messageId, {
				...row,
				status: "deleted",
				files: undefined,
			});
		},
		async remove(threadId, messageId) {
			const row = active().threadMessages.get(messageId);
			if (row?.threadId === threadId) active().threadMessages.delete(messageId);
		},
		async markStatus(threadId, messageId, status) {
			const row = active().threadMessages.get(messageId);
			if (row === undefined || row.threadId !== threadId) return;
			active().threadMessages.set(messageId, { ...row, status });
		},
		async updateDeliveryStatus(messageId, status, readBy, chatId) {
			const row = active().threadMessages.get(messageId);
			if (row === undefined) return;
			if (chatId !== undefined && row.chatId !== chatId) return;
			active().threadMessages.set(messageId, {
				...row,
				deliveryStatus: status,
				readBy: readBy ?? row.readBy,
				_updatedAt: new Date().toISOString(),
			});
		},
		async updateViewCount(messageId, viewCount, chatId) {
			const row = active().threadMessages.get(messageId);
			if (row === undefined) return;
			if (chatId !== undefined && row.chatId !== chatId) return;
			if ((row.viewCount ?? 0) >= viewCount) return;
			active().threadMessages.set(messageId, {
				...row,
				viewCount,
				_updatedAt: new Date().toISOString(),
			});
		},
		async markAsRead(messageIds, chatId) {
			for (const id of messageIds) {
				const row = active().threadMessages.get(id);
				if (row === undefined) continue;
				if (chatId !== undefined && row.chatId !== chatId) continue;
				active().threadMessages.set(id, {
					...row,
					deliveryStatus: "read",
					_updatedAt: new Date().toISOString(),
				});
			}
		},
	};

	const threads: StoragePort["threads"] = {
		async getAll() {
			return [...active().threads.values()].map((t) => cloneValue(t));
		},
		async getByChat(chatId) {
			return [...active().threads.values()]
				.filter((t) => t.chatId === chatId)
				.map((t) => cloneValue(t));
		},
		async getById(id) {
			const thread = active().threads.get(id);
			return thread === undefined ? undefined : cloneValue(thread);
		},
		async upsert(thread) {
			active().threads.set(
				thread.id,
				cloneValue({ ...thread, _updatedAt: new Date().toISOString() }),
			);
		},
		async upsertMany(list) {
			for (const thread of list) await threads.upsert(thread);
		},
		async bumpMessageCount(id, delta) {
			const existing = active().threads.get(id);
			if (existing === undefined) return;
			active().threads.set(id, {
				...existing,
				messageCount: Math.max(0, (existing.messageCount ?? 0) + delta),
			});
		},
		async remove(id) {
			active().threads.delete(id);
		},
		async removeByChat(chatId) {
			for (const [id, thread] of active().threads) {
				if (thread.chatId === chatId) active().threads.delete(id);
			}
		},
	};

	const outbox: StoragePort["outbox"] = {
		async list() {
			return [...active().outbox.values()]
				.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
				.map((op) => cloneValue(op));
		},
		async enqueue(op) {
			active().outbox.set(op.opId, cloneValue(op));
		},
		async remove(opId) {
			active().outbox.delete(opId);
		},
		async update(op) {
			active().outbox.set(op.opId, cloneValue(op));
		},
		async removeByChat(chatId) {
			const data = active();
			for (const [id, op] of data.outbox) {
				if (op.chatId !== chatId) continue;
				if ("pendingFileClientIds" in op) {
					for (const blobId of op.pendingFileClientIds) {
						data.pendingBlobs.delete(blobId);
					}
				}
				data.outbox.delete(id);
			}
		},
		async count() {
			return active().outbox.size;
		},
	};

	const pendingBlobs: StoragePort["pendingBlobs"] = {
		async put(blob) {
			active().pendingBlobs.set(blob.id, cloneValue(blob));
		},
		async get(id) {
			const blob = active().pendingBlobs.get(id);
			return blob === undefined ? undefined : cloneValue(blob);
		},
		async delete(id) {
			active().pendingBlobs.delete(id);
		},
		async deleteMany(ids) {
			for (const id of ids) active().pendingBlobs.delete(id);
		},
		async listIds() {
			return [...active().pendingBlobs.keys()];
		},
	};

	function buildTx(
		data: AccountData,
		ensurePinned: () => void,
	): OptimisticTxPort {
		const tx: OptimisticTxPort = {
			async upsertMessage(message, status) {
				ensurePinned();
				const previous = upsertMessageRow(data, message, status);
				return previous === undefined ? undefined : cloneValue(previous);
			},
			async upsertThreadMessage(message, threadId, status) {
				ensurePinned();
				const previous = upsertThreadMessageRow(
					data,
					message,
					threadId,
					status,
				);
				return previous === undefined ? undefined : cloneValue(previous);
			},
			async bumpThreadCount(threadId, delta) {
				ensurePinned();
				const existing = data.threads.get(threadId);
				if (existing === undefined) return;
				data.threads.set(threadId, {
					...existing,
					messageCount: Math.max(0, (existing.messageCount ?? 0) + delta),
				});
			},
			async putPendingBlobs(blobs) {
				for (const blob of blobs) {
					await Promise.resolve();
					ensurePinned();
					data.pendingBlobs.set(blob.id, cloneValue(blob));
				}
			},
			async enqueueOutbox(op) {
				ensurePinned();
				data.outbox.set(op.opId, cloneValue(op));
			},
			async applyDeleteMessage(chatId, messageId) {
				ensurePinned();
				const row = data.messages.get(messageId);
				if (row === undefined || row.chatId !== chatId) return;
				data.messages.set(messageId, {
					...row,
					status: "deleted",
					files: undefined,
				});
				return cloneValue(row.files);
			},
			async applyDeleteThreadMessage(threadId, messageId) {
				ensurePinned();
				const row = data.threadMessages.get(messageId);
				if (row === undefined || row.threadId !== threadId) return;
				data.threadMessages.set(messageId, {
					...row,
					status: "deleted",
					files: undefined,
				});
				return cloneValue(row.files);
			},
			async removeMessage(chatId, messageId) {
				ensurePinned();
				const row = data.messages.get(messageId);
				if (row === undefined || row.chatId !== chatId) return;
				data.messages.delete(messageId);
				return cloneValue(row.files);
			},
			async removeThreadMessage(threadId, messageId) {
				ensurePinned();
				const row = data.threadMessages.get(messageId);
				if (row === undefined || row.threadId !== threadId) return;
				data.threadMessages.delete(messageId);
				return cloneValue(row.files);
			},
			async removeOutbox(opId) {
				ensurePinned();
				data.outbox.delete(opId);
			},
			async deletePendingBlobs(ids) {
				for (const id of ids) {
					await Promise.resolve();
					ensurePinned();
					data.pendingBlobs.delete(id);
				}
			},
		};
		return tx;
	}

	const storage: InMemoryStorage = {
		meta,
		chats,
		messages,
		threadMessages,
		threads,
		outbox,
		pendingBlobs,
		getActiveAccountKey: () => activeKey,
		setActiveAccountKey(key) {
			activeKey = key;
		},
		setBackgroundSession(session) {
			backgroundSession = session === null ? null : cloneValue(session);
		},
		async readBackgroundSession() {
			return backgroundSession === null ? null : cloneValue(backgroundSession);
		},
		async clearBackgroundSession() {
			backgroundSession = null;
		},
		async runReadWriteTx(stores, fn) {
			const data = active();
			const pinnedKey = activeKey;
			const snapshot = cloneAccount(data);
			const ensurePinned = () => {
				if (activeKey !== pinnedKey) throw new Error("sync account changed");
			};
			const guardedTx = buildTx(data, ensurePinned);
			const requiredStore: Record<keyof OptimisticTxPort, string> = {
				upsertMessage: "messages",
				upsertThreadMessage: "threadMessages",
				bumpThreadCount: "threads",
				putPendingBlobs: "pendingBlobs",
				enqueueOutbox: "outbox",
				applyDeleteMessage: "messages",
				applyDeleteThreadMessage: "threadMessages",
				removeMessage: "messages",
				removeThreadMessage: "threadMessages",
				removeOutbox: "outbox",
				deletePendingBlobs: "pendingBlobs",
			};
			const allowed = new Set<string>(stores);
			const wrapped = Object.fromEntries(
				Object.entries(guardedTx).map(([name, method]) => [
					name,
					(...args: unknown[]) => {
						ensurePinned();
						const store = requiredStore[name as keyof OptimisticTxPort];
						if (!allowed.has(store)) {
							throw new Error(`store ${store} is not part of the transaction`);
						}
						return (method as (...a: unknown[]) => Promise<unknown>)(...args);
					},
				]),
			) as unknown as OptimisticTxPort;
			try {
				const result = await fn(wrapped);
				return result;
			} catch (error) {
				// Restore only stores that took part in the transaction, in the
				// account that opened it.
				for (const store of stores) {
					const source = snapshot[store as keyof AccountData] as Map<
						string,
						unknown
					>;
					const target = data[store as keyof AccountData] as Map<
						string,
						unknown
					>;
					target.clear();
					for (const [key, value] of source) target.set(key, value);
				}
				throw error;
			}
		},
		async applyReadState(messageId, readerId, chatId) {
			const data = active();
			let changed = false;
			const row = data.messages.get(messageId);
			if (
				row !== undefined &&
				(chatId === undefined || row.chatId === chatId) &&
				(row.deliveryStatus !== "read" || !row.readBy?.includes(readerId))
			) {
				const readBy = row.readBy?.includes(readerId)
					? row.readBy
					: [...(row.readBy ?? []), readerId];
				changed = true;
				data.messages.set(messageId, {
					...row,
					deliveryStatus: "read",
					readBy,
					_updatedAt: new Date().toISOString(),
				});
			}
			const threadRow = data.threadMessages.get(messageId);
			if (
				threadRow !== undefined &&
				(chatId === undefined || threadRow.chatId === chatId) &&
				(threadRow.deliveryStatus !== "read" ||
					!threadRow.readBy?.includes(readerId))
			) {
				const readBy = threadRow.readBy?.includes(readerId)
					? threadRow.readBy
					: [...(threadRow.readBy ?? []), readerId];
				changed = true;
				data.threadMessages.set(messageId, {
					...threadRow,
					deliveryStatus: "read",
					readBy,
					_updatedAt: new Date().toISOString(),
				});
			}
			if (changed) notifyChange();
		},
		async applyViewCount(messageId, viewCount, chatId) {
			const data = active();
			let changed = false;
			for (const map of [data.messages, data.threadMessages]) {
				const row = map.get(messageId);
				if (row === undefined) continue;
				if (chatId !== undefined && row.chatId !== chatId) continue;
				if ((row.viewCount ?? 0) >= viewCount) continue;
				changed = true;
				map.set(messageId, {
					...row,
					viewCount,
					_updatedAt: new Date().toISOString(),
				});
			}
			if (changed) notifyChange();
		},
		async applyReactionsState(messageId, reactions: ReactionSummary[], chatId) {
			const data = active();
			let changed = false;
			for (const map of [data.messages, data.threadMessages]) {
				const row = map.get(messageId);
				if (row === undefined || row.status === "deleted") continue;
				if (chatId !== undefined && row.chatId !== chatId) continue;
				const current = new Map(
					(row.reactions ?? []).map((item) => [item.emoji, item]),
				);
				const next = new Map(reactions.map((item) => [item.emoji, item]));
				let same = current.size === next.size;
				if (same) {
					for (const [emoji, item] of next) {
						const prev = current.get(emoji);
						if (
							prev === undefined ||
							prev.count !== item.count ||
							prev.me !== item.me
						) {
							same = false;
							break;
						}
					}
				}
				if (same) continue;
				changed = true;
				map.set(messageId, {
					...row,
					reactions: cloneValue(reactions),
					_updatedAt: new Date().toISOString(),
				});
			}
			if (changed) notifyChange();
		},
	};
	return storage;
}

export type {
	Chat,
	Message,
	StoredMessage,
	StoredStatus,
	StoredThread,
	StoredThreadMessage,
	StoredThreadStatus,
	Thread,
};

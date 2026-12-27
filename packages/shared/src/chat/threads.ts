import { getThreadMessages } from "../api/index.ts";
import {
	getMyKeyPair,
	hasLocalLock,
	isLocalLockUnlocked,
} from "../e2ee/keys.ts";
import { decryptMessage } from "../e2ee/message.ts";
import {
	messagesRepo,
	outboxRepo,
	threadMessagesRepo,
	threadsRepo,
} from "../repositories.ts";
import {
	getCrypto,
	getNetwork,
	getNotifications,
	getTranslator,
} from "../runtime.ts";
import { getActiveAccountKey } from "../storage.ts";
import { scheduleSync } from "../sync/syncEngine.ts";
import type { Message, Thread } from "../types/api.ts";
import type { StoredThread, StoredThreadMessage } from "../types/storage.ts";
import { stripMeta } from "../utils/helpers.ts";
import {
	adoptOrCreateThread,
	decryptMessageContentSafe,
	optimisticThreadRow,
} from "./threadActions.ts";

export const THREADS_PAGE_SIZE = 30;

export function buildThreadMaps(allStored: StoredThread[] | undefined): {
	threadsMap: Record<string, Thread>;
	messageToThread: Record<string, string>;
} {
	const tm: Record<string, Thread> = {};
	const mt: Record<string, string> = {};
	if (allStored) {
		for (const t of allStored) {
			const thread = stripMeta(t);
			tm[thread.id] = thread;
			mt[thread.parentMessageId] = thread.id;
		}
	}
	return { threadsMap: tm, messageToThread: mt };
}

// decryptThreadMessages filters tombstones, decrypts encrypted rows and keeps
// queued/failed status so the thread feed renders the same delivery state as
// the main feed. While a local lock is closed it returns an empty list.
export async function decryptThreadMessages(
	stored: StoredThreadMessage[] | undefined,
	userId: string | undefined,
): Promise<Message[]> {
	let locked = false;
	try {
		locked = (await hasLocalLock()) && !isLocalLockUnlocked();
	} catch {
		locked = false;
	}
	if (locked) return [];
	const key = await getMyKeyPair();
	const out = await Promise.all(
		(stored ?? []).map(async (m) => {
			if (m.status === "deleted") return null;
			const { _updatedAt: _u, threadId: _tid, status, ...rest } = m;
			void _u;
			void _tid;
			const message =
				userId === undefined ? rest : await decryptMessage(m, userId, key);
			return {
				...message,
				status,
			};
		}),
	);
	return out.flatMap((m) => (m === null ? [] : [m]));
}

export async function resolveThreadParentTexts(
	threadsMap: Record<string, Thread>,
	userId: string | undefined,
): Promise<Record<string, string>> {
	let locked = false;
	try {
		locked = (await hasLocalLock()) && !isLocalLockUnlocked();
	} catch {
		locked = false;
	}
	if (locked) return {};
	const key = await getMyKeyPair();
	const list = Object.values(threadsMap);
	const entries = await Promise.all(
		list.map(async (t): Promise<[string, string]> => {
			const parent = await messagesRepo.getByIdAny(t.parentMessageId, t.chatId);
			if (parent === undefined) return [t.id, t.parentMessageText];
			if (parent.status === "deleted") return [t.id, ""];
			if (!parent.encrypted) return [t.id, parent.text];
			if (userId !== undefined && key !== null) {
				try {
					const content = await decryptMessageContentSafe(parent, userId, key);
					return [t.id, content];
				} catch {
					return [t.id, getTranslator().translate("message.undecryptable")];
				}
			}
			return [t.id, getTranslator().translate("message.undecryptable")];
		}),
	);
	return Object.fromEntries(entries);
}

export interface InitialThreadFetchParams {
	token: string;
	thread: Thread;
	activeThreadId: string;
	currentActiveThreadId: string | null;
	onHasMore: (hasMore: boolean) => void;
}

export interface LoadMoreThreadParams {
	token: string;
	activeThreadId: string;
	currentActiveThreadId: string | null;
	threadsMap: Record<string, Thread>;
	onHasMore: (hasMore: boolean) => void;
	onLoadingChange: (loading: boolean) => void;
}

// ThreadMessagePager owns per-thread cursors, initial-fetch deduplication and
// the in-flight guard for thread history pagination.
export class ThreadMessagePager {
	private nextCursors: Record<string, string | null> = {};
	private initialFetches = new Set<string>();
	private loadingMore = false;

	knownCursor(threadId: string): string | null | undefined {
		return this.nextCursors[threadId];
	}

	isInitialFetching(threadId: string): boolean {
		return this.initialFetches.has(threadId);
	}

	fetchInitial(params: InitialThreadFetchParams): void {
		const { token, thread, activeThreadId, currentActiveThreadId, onHasMore } =
			params;
		const tid = activeThreadId;
		const accountKey = getActiveAccountKey();
		this.initialFetches.add(tid);
		getThreadMessages(token, thread.chatId, tid, THREADS_PAGE_SIZE)
			.then(({ messages: msgs, nextCursor }) => {
				if (getActiveAccountKey() !== accountKey) return;
				void threadMessagesRepo.upsertMany(msgs, tid);
				const nxt = nextCursor != null && nextCursor !== "" ? nextCursor : null;
				this.nextCursors[tid] = nxt;
				if (currentActiveThreadId === tid) onHasMore(nxt !== null);
			})
			.catch(() => {
				getNotifications().notify("error.loadMessages");
			})
			.finally(() => {
				this.initialFetches.delete(tid);
			});
	}

	async loadMore(params: LoadMoreThreadParams): Promise<void> {
		const {
			token,
			activeThreadId,
			currentActiveThreadId,
			threadsMap,
			onHasMore,
			onLoadingChange,
		} = params;
		if (this.loadingMore) return;

		const cursor = this.nextCursors[activeThreadId];
		if (!cursor) return;

		if (!getNetwork().isOnline()) {
			getNotifications().notifyOfflineHistoryOnce(
				`${getActiveAccountKey() ?? ""}:${activeThreadId}`,
				getTranslator().translate("chat.historyOfflineHint"),
			);
			return;
		}

		const tid = activeThreadId;
		const accountKey = getActiveAccountKey();
		this.loadingMore = true;
		onLoadingChange(true);
		try {
			const thread = threadsMap[tid];
			if (!thread) return;
			const res = await getThreadMessages(
				token,
				thread.chatId,
				tid,
				THREADS_PAGE_SIZE,
				cursor,
			);
			if (getActiveAccountKey() !== accountKey) return;
			await threadMessagesRepo.upsertMany(res.messages, tid);
			const nxt =
				res.nextCursor != null && res.nextCursor !== "" ? res.nextCursor : null;
			this.nextCursors[tid] = nxt;
			if (currentActiveThreadId === tid) onHasMore(nxt !== null);
		} catch {
			getNotifications().notify("error.loadMessages");
		} finally {
			onLoadingChange(false);
			this.loadingMore = false;
		}
	}
}

export async function createThreadSession(params: {
	token: string | undefined;
	chatId: string;
	messageId: string;
	setActiveThreadId: (id: string) => void;
}): Promise<void> {
	const { token, chatId, messageId, setActiveThreadId } = params;
	if (!token) return;
	if (!getNetwork().isOnline()) {
		const parent = await messagesRepo.getByIdAny(messageId, chatId);
		await threadsRepo.upsert(
			optimisticThreadRow(chatId, messageId, {
				text: parent?.text,
				fromNick: parent?.fromNick,
			}),
		);
		await outboxRepo.enqueue({
			kind: "threadCreate",
			opId: getCrypto().randomUUID(),
			chatId,
			parentMessageId: messageId,
			createdAt: new Date().toISOString(),
			attempts: 0,
		});
		scheduleSync();
		setActiveThreadId(messageId);
		return;
	}
	await adoptOrCreateThread(token, chatId, messageId, setActiveThreadId);
}

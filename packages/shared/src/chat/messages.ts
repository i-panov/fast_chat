import { getMessages } from "../api/index.ts";
import {
	getMyKeyPair,
	hasLocalLock,
	isLocalLockUnlocked,
} from "../e2ee/keys.ts";
import { decryptMessage } from "../e2ee/message.ts";
import { messagesRepo } from "../repositories.ts";
import { getNetwork, getNotifications, getTranslator } from "../runtime.ts";
import { getActiveAccountKey } from "../storage.ts";
import type { Message, MessageStatus } from "../types/api.ts";
import type { StoredMessage } from "../types/storage.ts";
import { stripMeta } from "../utils/helpers.ts";

export interface MessageWithStatus extends Message {
	status: MessageStatus;
}

export const MESSAGES_PAGE_SIZE = 30;

const DECRYPT_CACHE_MAX = 1000;

function evictDecryptCache(cache: Map<string, MessageWithStatus>): void {
	while (cache.size > DECRYPT_CACHE_MAX) {
		const oldest = cache.keys().next().value;
		if (oldest === undefined) break;
		cache.delete(oldest);
	}
}

export function toClientMessage(sm: StoredMessage): MessageWithStatus {
	const base = stripMeta(sm);
	const status: MessageStatus = sm.status === "deleted" ? "sent" : sm.status;
	return {
		...base,
		status,
		deliveryStatus: sm.deliveryStatus,
		readBy: sm.readBy,
		viewCount: sm.viewCount,
	};
}

export interface DecryptMessagesParams {
	stored: StoredMessage[] | undefined;
	chatId: string | null;
	userId: string | undefined;
	lockRevision: number;
	identityTrustRevision: number;
	isAlive: () => boolean;
}

// MessageListDecryptor decrypts E2E ciphertext at the render boundary and
// keeps per-message revision caches so unrelated DB notifications do not
// re-decrypt the whole history. It is platform-neutral and safe to reset when
// the active account or a local lock changes.
export class MessageListDecryptor {
	private cache = new Map<string, MessageWithStatus>();
	private revisions = new Map<string, Set<string>>();
	private owner: string | undefined;
	private last: { key: string; value: MessageWithStatus[] } | null = null;

	private clearCaches(): void {
		this.cache.clear();
		this.revisions.clear();
		this.last = null;
	}

	async decrypt(
		params: DecryptMessagesParams,
	): Promise<MessageWithStatus[] | null> {
		const {
			stored,
			chatId,
			userId,
			lockRevision,
			identityTrustRevision,
			isAlive,
		} = params;
		if (this.owner !== userId) {
			this.owner = userId;
			this.clearCaches();
		}

		let locked = false;
		try {
			locked = (await hasLocalLock()) && !isLocalLockUnlocked();
		} catch {
			locked = false;
		}
		if (locked) {
			this.clearCaches();
			return [];
		}
		if (!isAlive()) return null;

		const items = stored ?? [];
		const revisions = items
			.map((s) => `${s.id}:${s.status}:${s._updatedAt}`)
			.join("|");
		const signature = `${chatId ?? "none"}|${lockRevision}|${identityTrustRevision}|${revisions}`;
		if (this.last !== null && this.last.key === signature) {
			return this.last.value;
		}

		const key = await getMyKeyPair();
		const out: MessageWithStatus[] = [];
		const CHUNK = 20;
		for (let i = 0; i < items.length && isAlive(); i += CHUNK) {
			const chunk = await Promise.all(
				items.slice(i, i + CHUNK).map(async (sm) => {
					if (sm.status === "deleted") return null;
					if (chatId !== null && sm.chatId !== chatId) return null;

					const cacheKey = `${sm.id}:${sm._updatedAt}:${sm.status}`;
					const cached = this.cache.get(cacheKey);
					if (cached !== undefined && !cached.undecryptable) {
						return { cacheKey, id: sm.id, fresh: false, client: cached };
					}

					const decrypted =
						userId === undefined ? sm : await decryptMessage(sm, userId, key);
					const client = toClientMessage({ ...sm, ...decrypted });
					this.cache.set(cacheKey, client);
					return { cacheKey, id: sm.id, fresh: true, client };
				}),
			);
			for (const entry of chunk) {
				if (entry === null) continue;
				if (entry.fresh) {
					let revs = this.revisions.get(entry.id);
					if (revs === undefined) {
						if (this.revisions.size > DECRYPT_CACHE_MAX * 2) {
							this.revisions.clear();
						}
						revs = new Set();
						this.revisions.set(entry.id, revs);
					} else {
						for (const k of revs) {
							if (k !== entry.cacheKey) {
								this.cache.delete(k);
								revs.delete(k);
							}
						}
					}
					revs.add(entry.cacheKey);
					evictDecryptCache(this.cache);
				}
				out.push(entry.client);
			}
		}
		if (!isAlive()) return null;

		this.last = { key: signature, value: out };
		return out;
	}
}

export interface MessagePageCallbacks {
	onLoadingChange: (loading: boolean) => void;
	onHasMore: (hasMore: boolean) => void;
}

export interface LoadMessagesPageParams extends MessagePageCallbacks {
	token: string;
	chatId: string;
	userId: string | undefined;
}

// MessagePager owns per-account/chat cursors and in-flight guards for the
// chat history feed.
export class MessagePager {
	private nextCursors: Record<string, string | null> = {};
	private loading = new Set<string>();

	cursorKey(userId: string | undefined, chatId: string): string {
		return `${userId ?? ""}:${chatId}`;
	}

	knownCursor(cursorKey: string): string | null | undefined {
		return this.nextCursors[cursorKey];
	}

	async loadMore(params: LoadMessagesPageParams): Promise<void> {
		const { token, chatId, userId, onLoadingChange, onHasMore } = params;
		const cursorKey = this.cursorKey(userId, chatId);
		if (this.loading.has(cursorKey)) return;

		const cursor = this.nextCursors[cursorKey] ?? null;
		if (cursor === null && this.nextCursors[cursorKey] !== undefined) return;

		if (!getNetwork().isOnline()) {
			getNotifications().notifyOfflineHistoryOnce(
				cursorKey,
				getTranslator().translate("chat.historyOfflineHint"),
			);
			onHasMore(true);
			return;
		}

		const accountKey = getActiveAccountKey();
		this.loading.add(cursorKey);
		onLoadingChange(true);
		try {
			const res = await getMessages(token, chatId, {
				limit: MESSAGES_PAGE_SIZE,
				before: cursor === null ? undefined : cursor,
			});
			if (getActiveAccountKey() !== accountKey) return;
			await messagesRepo.upsertMany(res.messages);

			const nxt =
				res.nextCursor != null && res.nextCursor !== "" ? res.nextCursor : null;
			this.nextCursors[cursorKey] = nxt;
			onHasMore(nxt !== null);
		} catch {
			getNotifications().notify("error.loadMessages");
		} finally {
			onLoadingChange(false);
			this.loading.delete(cursorKey);
		}
	}
}

export function hasKnownCursor(
	pager: MessagePager,
	userId: string | undefined,
	chatId: string,
): boolean {
	return pager.knownCursor(pager.cursorKey(userId, chatId)) !== undefined;
}

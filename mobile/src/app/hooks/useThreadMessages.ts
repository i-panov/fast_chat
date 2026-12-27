import { getThreadMessages } from "@fastchat/shared/api";
import {
	getMyKeyPair,
	hasLocalLock,
	isLocalLockUnlocked,
} from "@fastchat/shared/e2ee/keys";
import { decryptMessage } from "@fastchat/shared/e2ee/message";
import type { Message } from "@fastchat/shared/types/api";
import type { StoredThreadMessage } from "@fastchat/shared/types/storage";
import { stripMeta } from "@fastchat/shared/utils/helpers";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MobilePlatform } from "../../platform/runtime.ts";
import type { ChatMessage } from "./useLiveData.ts";
import { useLocalLockRevision } from "./useLocalLockRevision.ts";

function toThreadClientMessage(
	stored: StoredThreadMessage,
	decrypted: Message,
): ChatMessage {
	const { threadId: _threadId, ...base } = stripMeta(stored);
	void _threadId;
	return {
		...base,
		...decrypted,
		status: stored.status === "deleted" ? "sent" : stored.status,
		deliveryStatus: stored.deliveryStatus,
		readBy: stored.readBy,
		viewCount: stored.viewCount,
	};
}

export function useThreadMessages(params: {
	platform: MobilePlatform;
	token: string | undefined;
	chatId: string;
	threadId: string;
	userId: string | undefined;
}): {
	messages: ChatMessage[];
	loading: boolean;
	hasMore: boolean;
	loadingOlder: boolean;
	loadOlder: () => Promise<void>;
} {
	const { platform, token, chatId, threadId, userId } = params;
	const [messages, setMessages] = useState<ChatMessage[]>([]);
	const [loading, setLoading] = useState(false);
	const [hasMore, setHasMore] = useState(false);
	const [loadingOlder, setLoadingOlder] = useState(false);
	const cursorRef = useRef<string | null>(null);
	const lockRevision = useLocalLockRevision();
	const decryptCacheRef = useRef(
		new Map<string, { updatedAt: string; decrypted: Message }>(),
	);
	useEffect(() => {
		void lockRevision;
		void userId;
		decryptCacheRef.current.clear();
	}, [lockRevision, userId]);

	const loadFromDb = useCallback(async (): Promise<ChatMessage[]> => {
		const rows = await platform.storage.threadMessages.getByThread(threadId);
		let locked = false;
		try {
			locked = (await hasLocalLock()) && !isLocalLockUnlocked();
		} catch {
			locked = false;
		}
		const key = locked ? null : await getMyKeyPair();
		if (locked) decryptCacheRef.current.clear();
		const out: ChatMessage[] = [];
		for (const stored of rows) {
			if (stored.status === "deleted") continue;
			const cached = locked
				? undefined
				: decryptCacheRef.current.get(stored.id);
			if (cached !== undefined && cached.updatedAt === stored._updatedAt) {
				out.push(toThreadClientMessage(stored, cached.decrypted));
				continue;
			}
			const { _updatedAt: _updated, threadId: _tid, ...rest } = stored;
			void _updated;
			void _tid;
			const inputMessage: Message = {
				...rest,
				threadId,
				status: stored.status,
			};
			const decrypted =
				userId === undefined || locked
					? inputMessage
					: await decryptMessage(inputMessage, userId, key);
			if (!locked && userId !== undefined) {
				const cache = decryptCacheRef.current;
				cache.set(stored.id, {
					updatedAt: stored._updatedAt,
					decrypted,
				});
				if (cache.size > 1000) {
					const oldest = cache.keys().next();
					if (!oldest.done) cache.delete(oldest.value);
				}
			}
			out.push(toThreadClientMessage(stored, decrypted));
		}
		return out;
	}, [platform, threadId, userId]);

	useEffect(() => {
		void lockRevision;
		let alive = true;
		setLoading(true);
		cursorRef.current = null;
		setHasMore(false);
		const load = async () => {
			if (token !== undefined) {
				try {
					const response = await getThreadMessages(token, chatId, threadId, 30);
					if (!alive) return;
					cursorRef.current = response.nextCursor ?? null;
					setHasMore(Boolean(response.nextCursor));
					await platform.storage.threadMessages.upsertMany(
						response.messages,
						threadId,
					);
				} catch {
					// Offline: render local thread cache.
				}
			}
			const next = await loadFromDb();
			if (alive) {
				setMessages(next);
				setLoading(false);
			}
		};
		void load();
		const unsubscribe = platform.subscribeChanges(() => {
			void loadFromDb().then((next) => {
				if (alive) setMessages(next);
			});
		});
		return () => {
			alive = false;
			unsubscribe();
		};
	}, [platform, token, chatId, threadId, loadFromDb, lockRevision]);

	const loadOlder = useCallback(async (): Promise<void> => {
		if (token === undefined || loadingOlder) return;
		const before = cursorRef.current;
		if (before === null) return;
		setLoadingOlder(true);
		try {
			const response = await getThreadMessages(
				token,
				chatId,
				threadId,
				30,
				before,
			);
			cursorRef.current = response.nextCursor ?? null;
			setHasMore(Boolean(response.nextCursor));
			await platform.storage.threadMessages.upsertMany(
				response.messages,
				threadId,
			);
		} catch {
			// Keep cursor for retry.
		} finally {
			setLoadingOlder(false);
		}
	}, [chatId, loadingOlder, platform.storage.threadMessages, threadId, token]);

	return { messages, loading, hasMore, loadingOlder, loadOlder };
}

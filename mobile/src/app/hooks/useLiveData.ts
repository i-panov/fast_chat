import { getMessages } from "@fastchat/shared/api";
import {
	getMyKeyPair,
	hasLocalLock,
	isLocalLockUnlocked,
} from "@fastchat/shared/e2ee/keys";
import { decryptMessage } from "@fastchat/shared/e2ee/message";
import type {
	Chat,
	ChatLastMessageKind,
	Message,
	MessageStatus,
} from "@fastchat/shared/types/api";
import type { StoredMessage } from "@fastchat/shared/types/storage";
import { compareChats } from "@fastchat/shared/utils/chatOrder";
import { stripMeta } from "@fastchat/shared/utils/helpers";
import { markdownPreview } from "@fastchat/shared/utils/markdownPreview";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { useLocalLockRevision } from "./useLocalLockRevision.ts";

const INITIAL_WINDOW = 30;

interface ChatsState {
	accountKey: string | null;
	chats: Chat[];
	hydrated: boolean;
}

// Keep the last local list per account so returning from a chat/profile
// paints immediately instead of showing a spinner or an empty state.
const chatsCache = new Map<string, Chat[]>();

export function clearChatsCache(): void {
	chatsCache.clear();
}

export function useChats(
	platform: MobilePlatform,
	accountKey: string | null,
): { chats: Chat[]; loading: boolean } {
	const lockRevision = useLocalLockRevision();
	const [state, setState] = useState<ChatsState>(() => {
		if (accountKey === null) {
			return { accountKey: null, chats: [], hydrated: true };
		}
		const cached = chatsCache.get(accountKey);
		return {
			accountKey,
			chats: cached ?? [],
			hydrated: cached !== undefined,
		};
	});

	// biome-ignore lint/correctness/useExhaustiveDependencies: lockRevision reloads decrypted content after an unlock/lock transition.
	useEffect(() => {
		let alive = true;
		if (accountKey === null) {
			setState({ accountKey: null, chats: [], hydrated: true });
			return;
		}
		// Passive effects run child-first, so ChatListScreen can mount before
		// useMobileClient's effect. Point SQLite at this account before reading
		// the local list, otherwise cold start reads the wrong (empty) DB and
		// flashes "No chats yet" until the first sync write.
		if (platform.storage.getActiveAccountKey() !== accountKey) {
			platform.storage.setActiveAccountKey(accountKey);
		}
		const load = async () => {
			try {
				const rows = await platform.storage.chats.getAll();
				if (!alive) return;
				const next = rows.map((row) => stripMeta(row)).sort(compareChats);
				chatsCache.set(accountKey, next);
				setState({ accountKey, chats: next, hydrated: true });
			} catch {
				if (!alive) return;
				setState((previous) => {
					if (previous.accountKey === accountKey) {
						return { ...previous, hydrated: true };
					}
					return {
						accountKey,
						chats: chatsCache.get(accountKey) ?? [],
						hydrated: true,
					};
				});
			}
		};
		void load();
		const unsubscribe = platform.subscribeChanges(() => {
			void load();
		});
		return () => {
			alive = false;
			unsubscribe();
		};
	}, [platform, accountKey, lockRevision]);

	const cachedForAccount =
		accountKey === null ? undefined : chatsCache.get(accountKey);
	const sameAccount = state.accountKey === accountKey;
	const chats =
		accountKey === null
			? []
			: sameAccount
				? state.chats
				: (cachedForAccount ?? []);
	const loading =
		accountKey !== null &&
		!(sameAccount ? state.hydrated : cachedForAccount !== undefined);
	return { chats, loading };
}

export interface ChatMessage extends Message {
	status: MessageStatus;
}

function toClientMessage(
	stored: StoredMessage,
	decrypted: Message,
): ChatMessage {
	const base = stripMeta(stored);
	return {
		...base,
		...decrypted,
		status: stored.status === "deleted" ? "sent" : stored.status,
		deliveryStatus: stored.deliveryStatus,
		readBy: stored.readBy,
		viewCount: stored.viewCount,
	};
}

export function useChatMessages(params: {
	platform: MobilePlatform;
	token: string | undefined;
	chatId: string | null;
	userId: string | undefined;
}): {
	messages: ChatMessage[];
	loading: boolean;
	hasMore: boolean;
	loadingOlder: boolean;
	loadOlder: () => Promise<void>;
} {
	const { platform, token, chatId, userId } = params;
	const [messages, setMessages] = useState<ChatMessage[]>([]);
	const [loading, setLoading] = useState(false);
	const [hasMore, setHasMore] = useState(false);
	const [loadingOlder, setLoadingOlder] = useState(false);
	const cursorRef = useRef<string | null>(null);
	const windowLimitRef = useRef(INITIAL_WINDOW);
	const loadingOlderRef = useRef(false);
	const messagesRef = useRef<ChatMessage[]>([]);
	messagesRef.current = messages;
	const lockRevision = useLocalLockRevision();
	const decryptCacheRef = useRef(
		new Map<string, { updatedAt: string; decrypted: Message }>(),
	);
	useEffect(() => {
		void lockRevision;
		void userId;
		decryptCacheRef.current.clear();
	}, [lockRevision, userId]);

	const decryptRows = useCallback(
		async (rows: StoredMessage[]): Promise<ChatMessage[]> => {
			let locked = false;
			try {
				locked = (await hasLocalLock()) && !isLocalLockUnlocked();
			} catch {
				locked = false;
			}
			const key = locked ? null : await getMyKeyPair();
			if (locked) decryptCacheRef.current.clear();
			const visible = rows.filter((stored) => stored.status !== "deleted");
			const out: ChatMessage[] = [];
			const BATCH = 8;
			for (let i = 0; i < visible.length; i += BATCH) {
				const chunk = visible.slice(i, i + BATCH);
				const decrypted = await Promise.all(
					chunk.map(async (stored) => {
						const cached = locked
							? undefined
							: decryptCacheRef.current.get(stored.id);
						if (
							cached !== undefined &&
							cached.updatedAt === stored._updatedAt
						) {
							return toClientMessage(stored, cached.decrypted);
						}
						const { _updatedAt: _updated, ...rest } = stored;
						void _updated;
						const inputMessage: Message = {
							...rest,
							status: stored.status === "deleted" ? "sent" : stored.status,
						};
						const plain =
							userId === undefined || locked
								? inputMessage
								: await decryptMessage(inputMessage, userId, key);
						if (!locked && userId !== undefined) {
							const cache = decryptCacheRef.current;
							cache.set(stored.id, {
								updatedAt: stored._updatedAt,
								decrypted: plain,
							});
							if (cache.size > 1000) {
								const oldest = cache.keys().next();
								if (!oldest.done) cache.delete(oldest.value);
							}
						}
						return toClientMessage(stored, plain);
					}),
				);
				out.push(...decrypted);
			}
			return out;
		},
		[userId],
	);

	const loadFromDb = useCallback(
		async (
			windowLimit: number = windowLimitRef.current,
		): Promise<ChatMessage[]> => {
			if (chatId === null) return [];
			const rows = await platform.storage.messages.getWindowByChat(
				chatId,
				windowLimit,
			);
			return decryptRows(rows);
		},
		[platform, chatId, decryptRows],
	);

	useEffect(() => {
		void lockRevision;
		let alive = true;
		if (chatId === null) {
			setMessages([]);
			setHasMore(false);
			cursorRef.current = null;
			windowLimitRef.current = INITIAL_WINDOW;
			return;
		}
		setLoading(true);
		cursorRef.current = null;
		windowLimitRef.current = INITIAL_WINDOW;
		setHasMore(false);
		const fetchAndLoad = async () => {
			// Offline-first: render the local cache immediately, then
			// refresh from the network in the background.
			const cached = await loadFromDb(INITIAL_WINDOW).catch(() => []);
			if (alive && cached.length > 0) {
				setMessages(cached);
				setLoading(false);
			}
			if (token !== undefined) {
				try {
					const response = await getMessages(token, chatId, { limit: 30 });
					if (!alive) return;
					cursorRef.current = response.nextCursor ?? null;
					setHasMore(Boolean(response.nextCursor));
					await platform.storage.messages.upsertMany(response.messages);
				} catch {
					// Offline: keep rendering the local cache.
				}
			}
			const next = await loadFromDb(windowLimitRef.current).catch(() => cached);
			if (alive) {
				setMessages(next);
				setLoading(false);
			}
		};
		void fetchAndLoad();
		const unsubscribe = platform.subscribeChanges(() => {
			void loadFromDb(windowLimitRef.current).then((next) => {
				if (alive) setMessages(next);
			});
		});
		return () => {
			alive = false;
			unsubscribe();
		};
	}, [platform, token, chatId, loadFromDb, lockRevision]);

	const loadOlder = useCallback(async (): Promise<void> => {
		if (chatId === null || token === undefined || loadingOlderRef.current)
			return;
		const current = messagesRef.current;
		const first = current[0];
		if (first === undefined) return;
		loadingOlderRef.current = true;
		setLoadingOlder(true);
		try {
			// Local rows older than the current first message render
			// instantly; only fall back to the network when SQLite has no
			// older page left.
			let rows = await platform.storage.messages.getOlderByChat(
				chatId,
				first.createdAt,
				first.id,
				INITIAL_WINDOW,
			);
			if (rows.length === 0) {
				const before = cursorRef.current;
				if (before === null) {
					setHasMore(false);
					return;
				}
				const response = await getMessages(token, chatId, {
					limit: 30,
					before,
				});
				cursorRef.current = response.nextCursor ?? null;
				setHasMore(Boolean(response.nextCursor));
				await platform.storage.messages.upsertMany(response.messages);
				rows = await platform.storage.messages.getOlderByChat(
					chatId,
					first.createdAt,
					first.id,
					INITIAL_WINDOW,
				);
			}
			if (rows.length === 0) return;
			const older = await decryptRows(rows);
			// Keep chronological ascending order; dedupe by id in case the
			// network page overlapped a local row.
			const seen = new Set(current.map((m) => m.id));
			const merged = [...older.filter((m) => !seen.has(m.id)), ...current];
			windowLimitRef.current = merged.length;
			setMessages(merged);
		} catch {
			// Keep the current window so a retry can load the same page.
		} finally {
			loadingOlderRef.current = false;
			setLoadingOlder(false);
		}
	}, [chatId, decryptRows, platform.storage.messages, token]);

	return { messages, loading, hasMore, loadingOlder, loadOlder };
}

export interface ChatLocalPreview {
	id: string;
	text?: string;
	kind?: ChatLastMessageKind;
}

export function useChatPreviews(
	platform: MobilePlatform,
	chats: Chat[],
	userId: string,
): Map<string, ChatLocalPreview> {
	const lockRevision = useLocalLockRevision();
	const idsKey = useMemo(() => {
		const ids = new Set<string>();
		for (const chat of chats) {
			if (chat.lastMessage?.encrypted === true) ids.add(chat.lastMessage.id);
		}
		return [...ids].join("\n");
	}, [chats]);
	const messageIds = useMemo(
		() => (idsKey === "" ? [] : idsKey.split("\n")),
		[idsKey],
	);
	const [previews, setPreviews] = useState<Map<string, ChatLocalPreview>>(
		() => new Map(),
	);
	const previewCacheRef = useRef(
		new Map<string, { updatedAt: string; preview: ChatLocalPreview | null }>(),
	);

	useEffect(() => {
		void lockRevision;
		previewCacheRef.current.clear();
		let alive = true;
		const resolve = async () => {
			if (!alive || messageIds.length === 0) {
				if (alive) setPreviews(new Map());
				return;
			}
			try {
				if ((await hasLocalLock()) && !isLocalLockUnlocked()) {
					previewCacheRef.current.clear();
					if (alive) setPreviews(new Map());
					return;
				}
				const key = await getMyKeyPair();
				const next = new Map<string, ChatLocalPreview>();
				for (const id of messageIds) {
					const stored = await platform.storage.messages.getByIdAny(id);
					if (stored === undefined || !alive) continue;
					const cached = previewCacheRef.current.get(id);
					if (cached !== undefined && cached.updatedAt === stored._updatedAt) {
						if (cached.preview !== null) next.set(id, cached.preview);
						continue;
					}
					const decrypted = await decryptMessage(stored, userId, key);
					let preview: ChatLocalPreview | null = null;
					if (decrypted.undecryptable !== true) {
						const text = markdownPreview(decrypted.text);
						if (text !== "") {
							preview = { id, text };
						} else {
							const file = decrypted.files?.[0];
							if (file !== undefined) {
								preview = { id, kind: file.fileType };
							} else if (decrypted.location !== undefined) {
								preview = { id, kind: "location" };
							}
						}
					}
					previewCacheRef.current.set(id, {
						updatedAt: stored._updatedAt,
						preview,
					});
					if (preview !== null) next.set(id, preview);
				}
				if (alive) setPreviews(next);
			} catch {
				// Keep the encrypted placeholder until keys/history arrive.
			}
		};
		void resolve();
		const unsubscribe = platform.subscribeChanges(() => {
			void resolve();
		});
		return () => {
			alive = false;
			unsubscribe();
		};
	}, [lockRevision, messageIds, platform, userId]);

	return previews;
}

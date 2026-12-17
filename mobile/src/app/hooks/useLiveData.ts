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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { useLocalLockRevision } from "./useLocalLockRevision.ts";

const INITIAL_WINDOW = 30;

export function useChats(
	platform: MobilePlatform,
	accountKey: string | null,
): { chats: Chat[]; loading: boolean } {
	const [chats, setChats] = useState<Chat[]>([]);
	const [loading, setLoading] = useState(true);
	const lockRevision = useLocalLockRevision();

	// biome-ignore lint/correctness/useExhaustiveDependencies: lockRevision reloads decrypted content after an unlock/lock transition.
	useEffect(() => {
		let alive = true;
		const load = async () => {
			if (accountKey === null) {
				if (alive) {
					setChats([]);
					setLoading(false);
				}
				return;
			}
			try {
				const rows = await platform.storage.chats.getAll();
				if (!alive) return;
				setChats(rows.map((row) => stripMeta(row)).sort(compareChats));
			} catch {
				// Offline-first: keep the last known list instead of
				// flashing an empty state on a transient DB lock/error.
			} finally {
				if (alive) setLoading(false);
			}
		};
		setLoading(true);
		void load();
		const unsubscribe = platform.subscribeChanges(() => {
			void load();
		});
		return () => {
			alive = false;
			unsubscribe();
		};
	}, [platform, accountKey, lockRevision]);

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

	const decryptRows = useCallback(
		async (rows: StoredMessage[]): Promise<ChatMessage[]> => {
			let locked = false;
			try {
				locked = (await hasLocalLock()) && !isLocalLockUnlocked();
			} catch {
				locked = false;
			}
			const key = locked ? null : await getMyKeyPair();
			const visible = rows.filter((stored) => stored.status !== "deleted");
			const out: ChatMessage[] = [];
			const BATCH = 8;
			for (let i = 0; i < visible.length; i += BATCH) {
				const chunk = visible.slice(i, i + BATCH);
				const decrypted = await Promise.all(
					chunk.map(async (stored) => {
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

	useEffect(() => {
		void lockRevision;
		let alive = true;
		const resolve = async () => {
			if (!alive || messageIds.length === 0) {
				if (alive) setPreviews(new Map());
				return;
			}
			try {
				if ((await hasLocalLock()) && !isLocalLockUnlocked()) {
					if (alive) setPreviews(new Map());
					return;
				}
				const key = await getMyKeyPair();
				const next = new Map<string, ChatLocalPreview>();
				for (const id of messageIds) {
					const stored = await platform.storage.messages.getByIdAny(id);
					if (stored === undefined || !alive) continue;
					const decrypted = await decryptMessage(stored, userId, key);
					if (decrypted.undecryptable === true) continue;
					const text = decrypted.text.trim();
					if (text !== "") {
						next.set(id, { id, text });
						continue;
					}
					const file = decrypted.files?.[0];
					if (file !== undefined) {
						next.set(id, { id, kind: file.fileType });
						continue;
					}
					if (decrypted.location !== undefined) {
						next.set(id, { id, kind: "location" });
					}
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

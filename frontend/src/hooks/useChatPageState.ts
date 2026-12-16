import { useNavigate, useRouterState, useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	ApiError,
	deleteChat,
	getPinnedMessages,
	pinMessage,
	subscribeChannelByHandle,
	unpinMessage,
} from "../api.ts";
import { callAvailability } from "../calls/callAvailability.ts";
import { toUiPhase } from "../calls/callUi.ts";
import type { MessageSelection } from "../context/MessageSelectionContext.tsx";
import { chatsRepo } from "../db/chatsRepo.ts";
import { outboxRepo } from "../db/outboxRepo.ts";
import { webCrypto } from "../platform/crypto.ts";
import { dropIntentsForChat } from "../sync/outbox/chatIntents.ts";
import { purgeSupersededChatOps } from "../sync/outbox/outboxChatOps.ts";
import { scheduleSync } from "../sync/syncEngine.ts";
import type { ChannelSearchResult, Chat, Message } from "../types/api.ts";
import type { ChatPageState } from "../types/chat.ts";
import { chatFromPath, privateChatRef } from "../utils/chat.ts";
import { emitNotification } from "../utils/notify.ts";
import { usePushNotifications } from "./usePushNotifications.ts";

// Shared by the three call entry points below: duplicating the literal trips
// sonarjs/no-duplicate-string, and a typo in any branch would show the raw
// key instead of the hint.
const OFFLINE_CALL_MESSAGE_KEY = "call.offlineUnavailable";

export function useActiveChatViewState(s: ChatPageState) {
	const [pinsOpen, setPinsOpen] = useState(false);
	const [pins, setPins] = useState<Message[]>([]);
	const [pinsLoading, setPinsLoading] = useState(false);
	const [forwarding, setForwarding] = useState<Message | null>(null);
	const [selectionMode, setSelectionMode] = useState(false);
	const [selected, setSelected] = useState<Set<string>>(new Set());
	const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
	const [bulkDeleting, setBulkDeleting] = useState(false);
	const [bulkError, setBulkError] = useState<string | null>(null);
	const chat = s.activeChat;
	const token = s.activeAccount?.token;
	// biome-ignore lint/correctness/useExhaustiveDependencies: chat?.id is the reset trigger, not a value read in the effect.
	useEffect(() => {
		setSelectionMode(false);
		setSelected(new Set());
		setConfirmBulkDelete(false);
	}, [chat?.id]);

	const loadPins = useCallback(async () => {
		if (chat === undefined || token === undefined) return;
		setPinsLoading(true);
		try {
			const result = await getPinnedMessages(token, chat.id);
			setPins(result.messages);
		} finally {
			setPinsLoading(false);
		}
	}, [chat, token]);

	const openPins = useCallback(() => {
		setPinsOpen(true);
		void loadPins();
	}, [loadPins]);

	const togglePin = useCallback(
		async (chatId: string, messageId: string) => {
			if (chat === undefined || token === undefined) return;
			const pinned = chat.pinnedMessageIds?.includes(messageId) === true;
			if (typeof navigator !== "undefined" && !navigator.onLine) {
				await outboxRepo.enqueue({
					kind: "pin",
					opId: webCrypto.randomUUID(),
					chatId,
					messageId,
					pinned: !pinned,
					previousPinned: pinned,
					createdAt: new Date().toISOString(),
					attempts: 0,
				});
				scheduleSync();
			} else if (pinned) {
				await unpinMessage(token, chatId, messageId);
			} else {
				await pinMessage(token, chatId, messageId);
			}
			const current = chat.pinnedMessageIds ?? [];
			const next = pinned
				? current.filter((id) => id !== messageId)
				: [messageId, ...current];
			await chatsRepo.upsert({ ...chat, pinnedMessageIds: next });
			if (pinsOpen) await loadPins();
		},
		[chat, token, pinsOpen, loadPins],
	);

	const toggleSelected = useCallback((messageId: string) => {
		setSelected((prev) => {
			const next = new Set(prev);
			if (next.has(messageId)) next.delete(messageId);
			else next.add(messageId);

			return next;
		});
	}, []);

	const startSelection = useCallback((messageId: string) => {
		setSelectionMode(true);
		setSelected(new Set([messageId]));
	}, []);

	const clearSelection = useCallback(() => {
		setSelectionMode(false);
		setSelected(new Set());
		setBulkError(null);
	}, []);

	const selection = useMemo<MessageSelection>(
		() => ({
			mode: selectionMode,
			selected,
			toggle: toggleSelected,
			start: startSelection,
			clear: clearSelection,
		}),
		[selectionMode, selected, toggleSelected, startSelection, clearSelection],
	);

	async function deleteSelected() {
		if (chat === undefined || selected.size === 0) return;
		setBulkDeleting(true);
		setBulkError(null);
		try {
			for (const messageId of selected) {
				await s.handleDeleteMessage(chat.id, messageId);
			}
			setConfirmBulkDelete(false);
			clearSelection();
		} catch (err) {
			setBulkError(err instanceof Error ? err.message : String(err));
		} finally {
			setBulkDeleting(false);
		}
	}

	return {
		chat,
		token,
		pinsOpen,
		setPinsOpen,
		pins,
		pinsLoading,
		forwarding,
		setForwarding,
		selectionMode,
		setSelectionMode,
		selected,
		selection,
		togglePin,
		openPins,
		deleteSelected,
		confirmBulkDelete,
		setConfirmBulkDelete,
		bulkDeleting,
		bulkError,
		setBulkError,
		clearSelection,
	};
}

// eslint-disable-next-line max-lines-per-function -- the page state groups pins, search, calls, routing and security gates.
export function useChatPageState(s: ChatPageState) {
	const { selectChat, handleOpenThread } = s;
	const { t } = useTranslation();
	const [messageSearchOpen, setMessageSearchOpen] = useState(false);
	// A nonce distinguishes repeated jumps to the same message: openChat
	// clears the target and the next line sets it again in one batch, which
	// does not change MessageList's state.
	const [scrollTarget, setScrollTarget] = useState<{
		messageId: string;
		nonce: number;
	} | null>(null);
	const scrollNonceRef = useRef(0);
	const [chatToDelete, setChatToDelete] = useState<Chat | null>(null);
	const [deletingChat, setDeletingChat] = useState(false);
	const [groupCallMinimized, setGroupCallMinimized] = useState(false);
	const [callMinimized, setCallMinimized] = useState(false);
	const [switchTarget, setSwitchTarget] = useState<{
		kind: "group" | "direct";
		chatId: string | null;
	} | null>(null);
	const requestGroupJoin = () => {
		if (typeof navigator !== "undefined" && !navigator.onLine) {
			// Buttons disable offline, but the switch dialog and future
			// callers can reach here too: never start signaling blind.
			emitNotification(t(OFFLINE_CALL_MESSAGE_KEY));
			return;
		}
		if (callAvailability(s).otherCall !== "none") {
			setSwitchTarget({ kind: "group", chatId: s.activeChatId });
			return;
		}
		void s.groupCall?.join();
	};

	const requestDirectCall = (chatId: string) => {
		if (typeof navigator !== "undefined" && !navigator.onLine) {
			emitNotification(t(OFFLINE_CALL_MESSAGE_KEY));
			return;
		}
		if (callAvailability(s).otherCall !== "none") {
			setSwitchTarget({ kind: "direct", chatId });
			return;
		}
		void s.startCall(chatId);
	};

	const confirmSwitch = async () => {
		if (typeof navigator !== "undefined" && !navigator.onLine) {
			setSwitchTarget(null);
			emitNotification(t(OFFLINE_CALL_MESSAGE_KEY));
			return;
		}
		const target = switchTarget;
		setSwitchTarget(null);
		if (target === null) return;

		const other = callAvailability(s).otherCall;
		if (other === "direct") {
			await s.hangupCall();
		} else if (other === "group") {
			await s.groupCall?.leave();
		}

		if (target.kind === "group") {
			await s.groupCall?.join();
			return;
		}
		if (target.chatId !== null) await s.startCall(target.chatId);
	};
	const groupUiPhase =
		s.groupCall === undefined ? undefined : toUiPhase(s.groupCall.phase);
	useEffect(() => {
		if (groupUiPhase !== "active") setGroupCallMinimized(false);
	}, [groupUiPhase]);

	const directUiPhase = toUiPhase(s.call.phase);
	useEffect(() => {
		if (directUiPhase !== "active" && directUiPhase !== "outgoing") {
			setCallMinimized(false);
		}
	}, [directUiPhase]);

	usePushNotifications(s.activeAccount?.token ?? "");

	const navigate = useNavigate();
	const deleteToken = s.activeAccount?.token;
	const currentChatId = s.activeChatId;
	const selectChatState = s.selectChat;
	const activeThread = s.activeThread;
	const closeThread = s.handleCloseThread;
	const cancelPendingChat = s.cancelPendingChat;

	const confirmDeleteChat = useCallback(async () => {
		if (chatToDelete === null || deleteToken === undefined) return;
		setDeletingChat(true);
		try {
			if (typeof navigator !== "undefined" && !navigator.onLine) {
				// Offline the delete waits in the outbox; the row stays until
				// the drain confirms it, so a terminal refusal cannot strand
				// a vanished chat. Delete-wins over queued renames/members.
				await purgeSupersededChatOps(chatToDelete.id);
				await dropIntentsForChat(chatToDelete.id);
				await outboxRepo.enqueue({
					kind: "chatDelete",
					opId: webCrypto.randomUUID(),
					chatId: chatToDelete.id,
					createdAt: new Date().toISOString(),
					attempts: 0,
				});
				scheduleSync();
				emitNotification(t("chat.pendingIntentQueued"));
			} else {
				await deleteChat(deleteToken, chatToDelete.id);
				// The SSE event does the same, but removing locally makes the row
				// disappear even when the event is delayed.
				await chatsRepo.remove(chatToDelete.id);
			}
			if (currentChatId === chatToDelete.id) {
				selectChatState(null);
				void navigate({
					to: "/chat",
					search: { chatId: undefined, threadId: undefined },
					replace: true,
				});
			}
			setChatToDelete(null);
		} catch {
			emitNotification(t("chat.deleteChatFailed"));
		} finally {
			setDeletingChat(false);
		}
	}, [chatToDelete, deleteToken, currentChatId, selectChatState, t, navigate]);
	const closeMobileChat = useCallback(() => {
		if (activeThread !== null) {
			closeThread();
			return;
		}
		cancelPendingChat();
		selectChatState(null);
		void navigate({
			to: "/chat",
			search: { chatId: undefined, threadId: undefined },
			replace: true,
		});
	}, [activeThread, closeThread, cancelPendingChat, selectChatState, navigate]);

	const pathname = useRouterState({
		select: (state) => state.location.pathname,
	});

	// A selection may come from a hook that does not know the router
	// (creating a group, starting a chat from search). The effect below writes
	// its canonical path once; openChat marks the chat it is already opening,
	// so a click does not produce a second history entry.
	const lastOpenedChatRef = useRef<string | null>(null);

	const navigateToChat = useCallback(
		(chat: Chat, replace = false) => {
			lastOpenedChatRef.current = chat.id;
			if (chat.type === "self") {
				void navigate({ to: "/favorite", replace });
			} else if (chat.type === "group") {
				void navigate({
					to: "/group/$groupId",
					params: { groupId: chat.id },
					replace,
				});
			} else if (chat.type === "channel") {
				void navigate({
					to: "/channel/$channelId",
					params: { channelId: chat.id },
					replace,
				});
			} else {
				void navigate({
					to: "/chat/$chatRef",
					params: { chatRef: privateChatRef(chat, s.user?.id ?? "") },
					search: { chatId: undefined, threadId: undefined },
					replace,
				});
			}
		},
		[navigate, s.user?.id],
	);

	const openChat = useCallback(
		(chatId: string) => {
			selectChat(chatId);
			// A pending jump belongs to the chat that requested it; a manual
			// switch must not inherit a stale target.
			setScrollTarget(null);
			const chat = s.chats.find((c) => c.id === chatId);
			if (chat !== undefined) {
				navigateToChat(chat);
			}
		},
		[selectChat, s.chats, navigateToChat],
	);

	const selectChannelResult = useCallback(
		(result: ChannelSearchResult) => {
			const token = s.activeAccount?.token;
			if (token === undefined) return;
			const existing = s.chats.find((chat) => chat.id === result.chatId);
			if (existing !== undefined) {
				openChat(existing.id);
				return;
			}
			void (async () => {
				try {
					const { chat } = await subscribeChannelByHandle(
						token,
						result.username,
					);
					await chatsRepo.upsert(chat);
					openChat(chat.id);
				} catch (err) {
					emitNotification(
						t(
							err instanceof ApiError && err.status === 409
								? "error.channelFull"
								: "error.requestFailed",
						),
					);
				}
			})();
		},
		[s.activeAccount?.token, s.chats, openChat, t],
	);

	useEffect(() => {
		if (!("serviceWorker" in navigator)) return;
		function handleMessage(event: MessageEvent) {
			const data = event.data as {
				type?: string;
				chatId?: string;
				threadId?: string;
			};
			if (data.type !== "NAVIGATE_TO_CHAT") return;
			if (typeof data.chatId !== "string") return;

			openChat(data.chatId);

			if (typeof data.threadId === "string") {
				handleOpenThread(data.threadId);
			}
		}

		const sw = navigator.serviceWorker;
		sw.addEventListener("message", handleMessage);

		return () => {
			sw.removeEventListener("message", handleMessage);
		};
	}, [openChat, handleOpenThread]);

	// The address is the source of truth: /chat/<user>, /group/<id> and
	// /favorite select a chat, /chat shows the list. Waiting for the sync is
	// intentional: an unknown reference must not clear a valid selection.
	// Going back to /chat clears the selection; the first render of /chat does
	// not, because a selection can be set before its path is written.
	// The effect only follows a *changed* address (or an empty selection): a
	// chat picked by a hook (createChat/group creation) re-writes its path in
	// the effect below, and overriding it here would bounce the selection back
	// to the chat still named in the URL.
	const previousPathRef = useRef(pathname);
	useEffect(() => {
		const pathChanged = previousPathRef.current !== pathname;
		previousPathRef.current = pathname;
		const chat = chatFromPath(pathname, s.chats, s.user?.id ?? "");
		if (chat !== undefined) {
			if (
				chat.id !== s.activeChatId &&
				(pathChanged || s.activeChatId === null)
			) {
				selectChat(chat.id);
			}
		} else if (pathname === "/chat" && pathChanged) {
			selectChat(null);
		}
	}, [pathname, s.chats, s.user?.id, s.activeChatId, selectChat]);

	// Selection made outside openChat (a new group, a chat started from the
	// search) still has to appear in the address bar. The address may still
	// name another chat, so the comparison is against the chat the path
	// resolves to, not against "/chat".
	useEffect(() => {
		if (s.activeChatId === null) return;
		if (lastOpenedChatRef.current === s.activeChatId) return;
		const fromPath = chatFromPath(pathname, s.chats, s.user?.id ?? "");
		if (fromPath?.id === s.activeChatId) return;
		const chat = s.chats.find((c) => c.id === s.activeChatId);
		if (chat !== undefined) navigateToChat(chat, true);
	}, [pathname, s.activeChatId, s.chats, s.user?.id, navigateToChat]);

	// Leaving or deleting a group clears the selection while the address still
	// names the group; go back to the list instead of keeping a dead link.
	const previousActiveChatRef = useRef<string | null>(null);
	useEffect(() => {
		if (
			previousActiveChatRef.current !== null &&
			s.activeChatId === null &&
			pathname !== "/chat"
		) {
			void navigate({
				to: "/chat",
				search: { chatId: undefined, threadId: undefined },
				replace: true,
			});
		}
		previousActiveChatRef.current = s.activeChatId;
	}, [s.activeChatId, pathname, navigate]);

	// Legacy links used ?chatId=; the /chat route validates them into search
	// (see routes/chat.tsx), and this effect consumes them once and moves to
	// the canonical path so the address stays shareable. The component reads
	// them only through useSearch, never window.location; navigating to the
	// canonical route already drops the legacy query.
	const chatSearch: { chatId?: unknown; threadId?: unknown } | undefined =
		useSearch({ strict: false });
	const legacyChatId =
		typeof chatSearch?.chatId === "string" ? chatSearch.chatId : null;
	const legacyThreadId =
		typeof chatSearch?.threadId === "string" ? chatSearch.threadId : null;
	useEffect(() => {
		if (legacyChatId === null) return;
		const chat = s.chats.find((c) => c.id === legacyChatId);
		if (chat === undefined) return;

		selectChat(chat.id);
		navigateToChat(chat, true);

		if (legacyThreadId !== null) {
			handleOpenThread(legacyThreadId);
		}
	}, [
		legacyChatId,
		legacyThreadId,
		s.chats,
		selectChat,
		navigateToChat,
		handleOpenThread,
	]);

	return {
		messageSearchOpen,
		setMessageSearchOpen,
		scrollTarget,
		setScrollTarget,
		scrollNonceRef,
		chatToDelete,
		setChatToDelete,
		deletingChat,
		groupCallMinimized,
		setGroupCallMinimized,
		callMinimized,
		setCallMinimized,
		switchTarget,
		setSwitchTarget,
		requestGroupJoin,
		requestDirectCall,
		confirmSwitch,
		confirmDeleteChat,
		openChat,
		selectChannelResult,
		closeMobileChat,
	};
}

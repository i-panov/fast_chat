import { fetchThreadsFromServer } from "@fastchat/shared/chat/threadActions";
import {
	buildThreadMaps,
	createThreadSession,
	decryptThreadMessages,
	resolveThreadParentTexts,
	ThreadMessagePager,
} from "@fastchat/shared/chat/threads";
import { getNetwork } from "@fastchat/shared/runtime";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { StoredThread, StoredThreadMessage } from "../db/schema.ts";
import { threadMessagesRepo } from "../db/threadMessagesRepo.ts";
import { threadsRepo } from "../db/threadsRepo.ts";
import { useLiveQuery } from "../db/useLiveQuery.ts";
import type { Message, Thread } from "../types/api.ts";
import { useAuth } from "./useAuth.tsx";
import { useIdentityTrustRevision } from "./useIdentityTrustRevision.ts";
import { useLocalLockRevision } from "./useLocalLockRevision.ts";

interface UseThreadsParams {
	token: string | undefined;
	chatId: string | null;
}

interface UseThreadsReturn {
	threads: Record<string, Thread>;
	messageToThread: Record<string, string>;
	activeThreadId: string | null;
	activeThread: Thread | null;
	activeThreadMessages: Message[];
	threadHasMore: boolean;
	threadIsLoadingMore: boolean;
	createThread: (chatId: string, messageId: string) => Promise<void>;
	openThread: (threadId: string) => void;
	closeThread: () => void;
	loadMoreThreadMessages: () => Promise<void>;
}

function useDecryptedThreadMessages(
	activeThreadMessagesStored: StoredThreadMessage[] | undefined,
	userId: string | undefined,
): Message[] {
	const [decryptedThreadMessages, setDecryptedThreadMessages] = useState<
		Message[]
	>([]);
	const lockRevision = useLocalLockRevision();
	const identityTrustRevision = useIdentityTrustRevision();

	useEffect(() => {
		let alive = true;
		void lockRevision;
		void identityTrustRevision;
		void decryptThreadMessages(activeThreadMessagesStored, userId)
			.then((messages) => {
				if (alive) setDecryptedThreadMessages(messages);
			})
			.catch(() => {
				// A DB reset during teardown must not become an unhandled rejection.
			});
		return () => {
			alive = false;
		};
	}, [activeThreadMessagesStored, userId, lockRevision, identityTrustRevision]);

	return decryptedThreadMessages;
}

function useThreadParentText(
	threadsMap: Record<string, Thread>,
	userId: string | undefined,
): Record<string, string> {
	const [threadParentText, setThreadParentText] = useState<
		Record<string, string>
	>({});
	const lockRevision = useLocalLockRevision();
	const identityTrustRevision = useIdentityTrustRevision();

	useEffect(() => {
		let alive = true;
		void lockRevision;
		void identityTrustRevision;
		void resolveThreadParentTexts(threadsMap, userId)
			.then((texts) => {
				if (alive) setThreadParentText(texts);
			})
			.catch(() => {
				// A DB reset during teardown must not become an unhandled rejection.
			});
		return () => {
			alive = false;
		};
	}, [threadsMap, userId, lockRevision, identityTrustRevision]);

	return threadParentText;
}

export function useThreads({
	token,
	chatId,
}: UseThreadsParams): UseThreadsReturn {
	const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
	const [threadHasMore, setThreadHasMore] = useState(false);
	const [threadIsLoadingMore, setThreadIsLoadingMore] = useState(false);

	const pagerRef = useRef<ThreadMessagePager | null>(null);
	const getPager = useCallback(() => {
		let pager = pagerRef.current;
		if (pager === null) {
			pager = new ThreadMessagePager();
			pagerRef.current = pager;
		}
		return pager;
	}, []);

	const allStored = useLiveQuery<StoredThread[]>(
		useCallback(() => {
			if (chatId === null) return Promise.resolve([]);
			return threadsRepo.getByChat(chatId);
		}, [chatId]),
	);

	const activeThreadMessagesStored = useLiveQuery<StoredThreadMessage[]>(
		useCallback(() => {
			if (activeThreadId === null) return Promise.resolve([]);
			return threadMessagesRepo.getByThread(activeThreadId);
		}, [activeThreadId]),
	);

	const { threadsMap, messageToThread } = useMemo(
		() => buildThreadMaps(allStored),
		[allStored],
	);

	const { activeAccount } = useAuth();
	const userId = activeAccount?.user.id;
	const activeThreadMessages = useDecryptedThreadMessages(
		activeThreadMessagesStored,
		userId,
	);
	const threadParentText = useThreadParentText(threadsMap, userId);

	const activeThreadIdRef = useRef(activeThreadId);
	useEffect(() => {
		activeThreadIdRef.current = activeThreadId;
	}, [activeThreadId]);

	useEffect(() => {
		if (!token || !chatId) return;
		fetchThreadsFromServer(token, chatId).catch(() => {});
	}, [token, chatId]);

	useEffect(() => {
		if (!token || !activeThreadId) {
			setThreadHasMore(false);
			return;
		}
		const pager = getPager();
		const knownCursor = pager.knownCursor(activeThreadId);
		if (knownCursor !== undefined) {
			setThreadHasMore(knownCursor !== null);
			return;
		}
		if (pager.isInitialFetching(activeThreadId)) return;
		const thread = threadsMap[activeThreadId];
		if (!thread) return;
		pager.fetchInitial({
			token,
			thread,
			activeThreadId,
			currentActiveThreadId: activeThreadIdRef.current,
			onHasMore: setThreadHasMore,
		});
	}, [activeThreadId, token, threadsMap, getPager]);

	const createThread = useCallback(
		async (cId: string, messageId: string) => {
			await createThreadSession({
				token,
				chatId: cId,
				messageId,
				setActiveThreadId,
			});
		},
		[token],
	);

	const openThread = useCallback((threadId: string) => {
		setActiveThreadId(threadId);
	}, []);

	const closeThread = useCallback(() => {
		setActiveThreadId(null);
	}, []);

	const loadMoreThreadMessages = useCallback(async () => {
		if (!activeThreadId || !token) return;
		await getPager().loadMore({
			token,
			activeThreadId,
			currentActiveThreadId: activeThreadIdRef.current,
			threadsMap,
			onHasMore: setThreadHasMore,
			onLoadingChange: setThreadIsLoadingMore,
		});
	}, [activeThreadId, token, threadsMap, getPager]);

	const activeThread = activeThreadId
		? (threadsMap[activeThreadId] ?? null)
		: null;

	useEffect(() => {
		if (!threadHasMore || activeThreadId === null) return;
		const network = getNetwork();
		const unsubscribe = network.onStatusChange(() => {
			if (network.isOnline()) void loadMoreThreadMessages();
		});
		return () => unsubscribe?.();
	}, [threadHasMore, activeThreadId, loadMoreThreadMessages]);

	const activeThreadWithText =
		activeThread !== null && threadParentText[activeThread.id] !== undefined
			? {
					...activeThread,
					parentMessageText: threadParentText[activeThread.id],
				}
			: activeThread;

	return {
		threads: threadsMap,
		messageToThread,
		activeThreadId,
		activeThread: activeThreadWithText,
		activeThreadMessages,
		threadHasMore,
		threadIsLoadingMore,
		createThread,
		openThread,
		closeThread,
		loadMoreThreadMessages,
	};
}

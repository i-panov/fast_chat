import {
	hasKnownCursor,
	MessageListDecryptor,
	MessagePager,
	type MessageWithStatus,
} from "@fastchat/shared/chat/messages";
import { getNetwork } from "@fastchat/shared/runtime";
import { useCallback, useEffect, useRef, useState } from "react";
import { messagesRepo } from "../db/messagesRepo.ts";
import type { StoredMessage } from "../db/schema.ts";
import { useLiveQuery } from "../db/useLiveQuery.ts";
import { useAuth } from "./useAuth.tsx";
import { useIdentityTrustRevision } from "./useIdentityTrustRevision.ts";
import { useLocalLockRevision } from "./useLocalLockRevision.ts";

interface UseMessagesParams {
	token: string | undefined;
	chatId: string | null;
}

interface UseMessagesReturn {
	messages: MessageWithStatus[];
	hasMore: boolean;
	isLoadingMore: boolean;
	loadMore: () => Promise<void>;
}

export function useMessages({
	token,
	chatId,
}: UseMessagesParams): UseMessagesReturn {
	const [hasMore, setHasMore] = useState(false);
	const [isLoadingMore, setIsLoadingMore] = useState(false);

	const decryptorRef = useRef<MessageListDecryptor | null>(null);
	const pagerRef = useRef<MessagePager | null>(null);

	const query = useCallback(() => {
		if (chatId === null) return Promise.resolve([] as StoredMessage[]);
		return messagesRepo.getByChat(chatId);
	}, [chatId]);
	const stored = useLiveQuery<StoredMessage[]>(query);

	const { activeAccount } = useAuth();
	const userId = activeAccount?.user.id;

	const [visible, setVisible] = useState<MessageWithStatus[]>([]);
	const lockRevision = useLocalLockRevision();
	const identityTrustRevision = useIdentityTrustRevision();

	useEffect(() => {
		let alive = true;
		let decryptor = decryptorRef.current;
		if (decryptor === null) {
			decryptor = new MessageListDecryptor();
			decryptorRef.current = decryptor;
		}

		void decryptor
			.decrypt({
				stored,
				chatId,
				userId,
				lockRevision,
				identityTrustRevision,
				isAlive: () => alive,
			})
			.then((messages) => {
				if (alive && messages !== null) setVisible(messages);
			})
			.catch(() => {
				// A DB reset during teardown must not become an unhandled rejection.
			});

		return () => {
			alive = false;
		};
	}, [stored, userId, lockRevision, identityTrustRevision, chatId]);

	const loadMore = useCallback(async () => {
		if (chatId === null || token === undefined) return;
		let pager = pagerRef.current;
		if (pager === null) {
			pager = new MessagePager();
			pagerRef.current = pager;
		}
		await pager.loadMore({
			token,
			chatId,
			userId,
			onLoadingChange: setIsLoadingMore,
			onHasMore: setHasMore,
		});
	}, [chatId, token, userId]);

	useEffect(() => {
		if (chatId === null || token === undefined) {
			setHasMore(false);
			return;
		}
		let pager = pagerRef.current;
		if (pager === null) {
			pager = new MessagePager();
			pagerRef.current = pager;
		}
		if (hasKnownCursor(pager, userId, chatId)) {
			const key = pager.cursorKey(userId, chatId);
			setHasMore(pager.knownCursor(key) !== null);
		} else {
			void loadMore();
		}
	}, [chatId, token, userId, loadMore]);

	useEffect(() => {
		if (!hasMore || chatId === null) return;
		const network = getNetwork();
		const unsubscribe = network.onStatusChange(() => {
			if (network.isOnline()) void loadMore();
		});
		return () => unsubscribe?.();
	}, [hasMore, chatId, loadMore]);

	return {
		messages: visible,
		hasMore,
		isLoadingMore,
		loadMore,
	};
}

import {
	type ChatsSnapshot,
	chatsForAccount,
	loadChatsSnapshot,
	reconcileActiveChatId,
} from "@fastchat/shared/chat/list";
import { getActiveAccountKey } from "@fastchat/shared/storage";
import { scheduleSync } from "@fastchat/shared/sync/syncEngine";
import { useCallback, useEffect, useState } from "react";
import { useLiveQuery } from "../db/useLiveQuery.ts";
import type { Chat } from "../types/api.ts";

interface UseChatListParams {
	token: string | undefined;
}

interface UseChatListReturn {
	chats: Chat[];
	activeChatId: string | null;
	activeChat: Chat | undefined;
	selectChat: (chatId: string | null) => void;
}

export function useChatList({ token }: UseChatListParams): UseChatListReturn {
	const [activeChatId, setActiveChatId] = useState<string | null>(null);
	const stored = useLiveQuery<ChatsSnapshot>(loadChatsSnapshot);

	useEffect(() => {
		if (token === undefined) return;
		scheduleSync();
	}, [token]);

	const accountKey = getActiveAccountKey();
	const chats = chatsForAccount(stored, accountKey);
	const activeChat = chats.find((c) => c.id === activeChatId);
	const reconciled = reconcileActiveChatId(activeChatId, activeChat);

	useEffect(() => {
		if (reconciled !== activeChatId) setActiveChatId(reconciled);
	}, [reconciled, activeChatId]);

	const selectChat = useCallback((chatId: string | null) => {
		setActiveChatId(chatId);
	}, []);

	return {
		chats,
		activeChatId,
		activeChat,
		selectChat,
	};
}

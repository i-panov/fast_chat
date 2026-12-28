import { scheduleSync } from "@fastchat/shared/sync/syncEngine";
import type { Chat } from "@fastchat/shared/types/api";
import { stripMeta } from "@fastchat/shared/utils/helpers";
import { useEffect, useRef, useState } from "react";
import type { MobileSessionSnapshot } from "../../../../app/MobileSession.ts";
import { useMobileBackStack } from "../../../../app/navigation/useSystemBack.ts";
import { useInviteLink } from "../../../../app/useInviteLink.ts";
import type { MobilePlatform } from "../../../../platform/runtime.ts";

// Notification and invite links can arrive before the chat row is synced
// locally (cold start from a killed process, a brand-new chat). Retry briefly
// as subscription changes land instead of silently dropping the navigation.
export function openStoredChat(
	platform: MobilePlatform,
	chatId: string,
	open: (chat: Chat) => void,
): () => void {
	let cancelled = false;
	let unsubscribe: (() => void) | null = null;
	let timer: ReturnType<typeof setTimeout> | null = null;
	const cleanup = () => {
		cancelled = true;
		unsubscribe?.();
		unsubscribe = null;
		if (timer !== null) {
			clearTimeout(timer);
			timer = null;
		}
	};
	const attempt = async (): Promise<boolean> => {
		const stored = await platform.storage.chats.getById(chatId);
		if (cancelled) return true;
		if (stored === undefined) return false;
		cleanup();
		open(stripMeta(stored));
		return true;
	};
	void attempt().then((found) => {
		if (found || cancelled) return;
		scheduleSync();
		unsubscribe = platform.subscribeChanges(() => {
			if (!cancelled) void attempt();
		});
		// Close the gap between the first lookup and subscribing to changes.
		void attempt();
		timer = setTimeout(cleanup, 15000);
	});
	return cleanup;
}

export type ProfilePanel =
	| "profile"
	| "notifications"
	| "security"
	| "sessions"
	| "admin"
	| "blocked";

function useResetOnAccountChange(
	accountKey: string | null,
	reset: () => void,
): void {
	const [lastAccountKey, setLastAccountKey] = useState<string | null>(
		accountKey,
	);
	if (lastAccountKey !== accountKey) {
		setLastAccountKey(accountKey);
		reset();
	}
}

export function useMobileNavigation(
	platform: MobilePlatform,
	account: MobileSessionSnapshot["activeAccount"],
) {
	const [activeChat, setActiveChat] = useState<Chat | null>(null);
	const [searchOpen, setSearchOpen] = useState(false);
	const [newChatOpen, setNewChatOpen] = useState(false);
	const [panel, setPanel] = useState<ProfilePanel | null>(null);
	const [addAccountOpen, setAddAccountOpen] = useState(false);
	const [recoveryOpen, setRecoveryOpen] = useState(false);
	const [callMinimized, setCallMinimized] = useState(false);
	const [incomingSnoozedCallId, setIncomingSnoozedCallId] = useState<
		string | null
	>(null);
	const [groupJoinChatId, setGroupJoinChatId] = useState<string | null>(null);
	const [focusMessage, setFocusMessage] = useState<{
		chatId: string;
		messageId: string;
	} | null>(null);
	const { inviteToken, setInviteToken } = useInviteLink(account !== null);
	const cancelPendingOpenRef = useRef<(() => void) | null>(null);

	// System back walks the state-machine stack instead of exiting.
	useMobileBackStack(account !== null, {
		panel,
		addAccountOpen,
		inviteToken,
		searchOpen,
		newChatOpen,
		recoveryOpen,
		activeChat,
		setPanel,
		setAddAccountOpen,
		setInviteToken,
		setSearchOpen,
		setNewChatOpen,
		setRecoveryOpen,
		setActiveChat,
	});

	const openChatById = (chatId: string) => {
		cancelPendingOpenRef.current?.();
		cancelPendingOpenRef.current = openStoredChat(platform, chatId, (chat) => {
			cancelPendingOpenRef.current = null;
			setSearchOpen(false);
			setNewChatOpen(false);
			setPanel(null);
			setAddAccountOpen(false);
			setRecoveryOpen(false);
			setInviteToken(null);
			setActiveChat(chat);
		});
	};
	useResetOnAccountChange(account?.user.id ?? null, () => {
		cancelPendingOpenRef.current?.();
		cancelPendingOpenRef.current = null;
		setActiveChat(null);
		setSearchOpen(false);
		setNewChatOpen(false);
		setPanel(null);
		setAddAccountOpen(false);
		setRecoveryOpen(false);
		setInviteToken(null);
		setGroupJoinChatId(null);
		setFocusMessage(null);
		setCallMinimized(false);
		setIncomingSnoozedCallId(null);
	});
	useEffect(() => () => cancelPendingOpenRef.current?.(), []);

	return {
		activeChat,
		setActiveChat,
		searchOpen,
		setSearchOpen,
		newChatOpen,
		setNewChatOpen,
		panel,
		setPanel,
		addAccountOpen,
		setAddAccountOpen,
		recoveryOpen,
		setRecoveryOpen,
		callMinimized,
		setCallMinimized,
		incomingSnoozedCallId,
		setIncomingSnoozedCallId,
		groupJoinChatId,
		setGroupJoinChatId,
		focusMessage,
		setFocusMessage,
		inviteToken,
		setInviteToken,
		openChatById,
	};
}

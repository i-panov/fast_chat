import type { Chat } from "@fastchat/shared/types/api";
import { stripMeta } from "@fastchat/shared/utils/helpers";
import { useState } from "react";
import type { MobileSessionSnapshot } from "../../../app/MobileSession.ts";
import { useInviteLink } from "../../../app/useInviteLink.ts";
import { useMobileBackStack } from "../../../app/useSystemBack.ts";
import type { MobilePlatform } from "../../../platform/runtime.ts";

export function openStoredChat(
	platform: MobilePlatform,
	chatId: string,
	open: (chat: Chat) => void,
): void {
	void platform.storage.chats.getById(chatId).then((stored) => {
		if (stored !== undefined) open(stripMeta(stored));
	});
}

export type ProfilePanel =
	| "profile"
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
		openStoredChat(platform, chatId, (chat) => {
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

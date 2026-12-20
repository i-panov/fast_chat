import { groupCallAvailability } from "@fastchat/shared/calls/groupCallAvailability";
import type { Chat, TypingPayload } from "@fastchat/shared/types/api";
import { useEffect, useState } from "react";
import type { GroupCallBus } from "../../app/hooks/call/groupCallBus.ts";
import type { MobileCall } from "../../app/hooks/call/useMobileCall.ts";
import { useMobileGroupCall } from "../../app/hooks/call/useMobileGroupCall.ts";
import { useChatComposerState } from "../../app/hooks/useChatComposerState.ts";
import {
	type ChatMessage,
	useChatMessages,
} from "../../app/hooks/useLiveData.ts";
import { useMobileMessageActions } from "../../app/hooks/useMobileMessageActions.ts";
import {
	useMarkLoadedAsRead,
	useMobileReadStatuses,
} from "../../app/hooks/useMobileReadStatuses.ts";
import { useMobileThreadOpener } from "../../app/hooks/useMobileThreadOpener.ts";
import { useI18n } from "../../i18n/store.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { KeyboardScreen } from "../common/KeyboardScreen.tsx";
import { ChatMessageList } from "./ChatMessageList.tsx";
import { ChatBottom } from "./parts/ChatBottom.tsx";
import {
	ChatHeaderBar,
	renderChatSubscreen,
} from "./parts/ChatScreenChrome.tsx";
import { PinnedMessagesModal } from "./parts/PinnedMessagesModal.tsx";

interface ChatScreenProps {
	platform: MobilePlatform;
	chat: Chat;
	title: string;
	token: string;
	userId: string;
	userNick: string;
	onBack: () => void;
	onChatUpdated?: (chat: Chat) => void;
	typingUsers?: Record<string, TypingPayload[]>;
	onTyping?: (chatId: string, active: boolean) => void;
	call: MobileCall;
	groupCallBus: GroupCallBus;
	groupJoinRequest?: string | null;
	onGroupJoinRequestDone?: () => void;
	focusMessageId?: string | null;
	onFocusConsumed?: () => void;
	callMinimized?: boolean;
	onRestoreCall?: () => void;
	incomingSnoozed?: boolean;
	onRestoreIncoming?: () => void;
}

function canPostInChat(chat: Chat, userId: string): boolean {
	return (
		chat.type !== "channel" ||
		chat.ownerId === userId ||
		chat.myRole === "owner" ||
		chat.myRole === "admin"
	);
}

function directCallPeer(chat: Chat, userId: string) {
	return chat.type === "private"
		? chat.members.find((member) => member.id !== userId)
		: undefined;
}

function avatarByMemberId(chat: Chat): Map<string, string | undefined> {
	return new Map(chat.members.map((m) => [m.id, m.avatarUrl]));
}

function useGroupJoinRequest(
	request: string | null,
	chatId: string,
	phase: string,
	join: () => Promise<void>,
	done?: () => void,
): void {
	useEffect(() => {
		if (request === null || request !== chatId) return;
		if (phase === "active" || phase === "joining") {
			done?.();
			return;
		}
		done?.();
		void join();
	}, [request, chatId, phase, join, done]);
}

function useFocusMessageLoader(
	focusMessageId: string | null,
	messages: ChatMessage[],
	hasMore: boolean,
	loadingOlder: boolean,
	loadOlder: () => Promise<void>,
): void {
	useEffect(() => {
		if (focusMessageId === null) return;
		if (messages.some((message) => message.id === focusMessageId)) return;
		if (!hasMore || loadingOlder) return;
		void loadOlder();
	}, [focusMessageId, messages, hasMore, loadingOlder, loadOlder]);
}

function PinnedModalSection(props: {
	visible: boolean;
	onClose: () => void;
	token: string;
	chat: Chat;
	actions: ReturnType<typeof useMobileMessageActions>;
	onChatUpdated?: (chat: Chat) => void;
}) {
	return (
		<PinnedMessagesModal
			visible={props.visible}
			onClose={props.onClose}
			token={props.token}
			chat={props.chat}
			onUnpin={async (messageId) => {
				const next = await props.actions.togglePin(props.chat, messageId);
				if (next !== null) props.onChatUpdated?.(next);
			}}
		/>
	);
}

function typingLabel(
	typingUsers: Record<string, TypingPayload[]> | undefined,
	userId: string,
	chatId: string,
): string | null {
	const names = (typingUsers?.[chatId] ?? [])
		.filter((user) => user.userId !== userId)
		.map((user) => user.nick);
	return names.length > 0 ? `${names.join(", ")} typing…` : null;
}

export function ChatScreen({
	platform,
	chat,
	title,
	token,
	userId,
	userNick,
	onBack,
	onChatUpdated,
	typingUsers,
	onTyping,
	call,
	groupCallBus,
	groupJoinRequest = null,
	onGroupJoinRequestDone,
	focusMessageId = null,
	onFocusConsumed,
	callMinimized = false,
	onRestoreCall,
	incomingSnoozed = false,
	onRestoreIncoming,
}: ChatScreenProps) {
	const { t } = useI18n();
	const { messages, loading, hasMore, loadingOlder, loadOlder } =
		useChatMessages({ platform, token, chatId: chat.id, userId });
	const actions = useMobileMessageActions({
		platform,
		token,
		userId,
		userNick,
		chatId: chat.id,
	});
	const { markVisibleAsRead } = useMobileReadStatuses({
		token,
		chatId: chat.id,
		userId,
	});
	useMarkLoadedAsRead(messages, userId, markVisibleAsRead);
	const composer = useChatComposerState({
		platform,
		actions,
		chatId: chat.id,
		onTyping,
	});
	const { activeThread, threadsByParent, openThread, clearThread } =
		useMobileThreadOpener({
			platform,
			chatId: chat.id,
			token,
			onError: composer.setError,
		});
	const groupCall = useMobileGroupCall({
		token,
		chatId: chat.id,
		userId,
		memberIds: chat.members.map((member) => member.id),
		bus: groupCallBus,
	});
	useGroupJoinRequest(
		groupJoinRequest,
		chat.id,
		groupCall.phase,
		groupCall.join,
		onGroupJoinRequestDone,
	);

	useFocusMessageLoader(
		focusMessageId,
		messages,
		hasMore,
		loadingOlder,
		loadOlder,
	);
	useEffect(() => {
		if (focusMessageId === null) return;
		if (messages.some((message) => message.id === focusMessageId)) return;
		if (!hasMore || loadingOlder) return;
		void loadOlder();
	}, [focusMessageId, messages, hasMore, loadingOlder, loadOlder]);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [groupCallMinimized, setGroupCallMinimized] = useState(false);
	const [pinsOpen, setPinsOpen] = useState(false);
	const canPost = canPostInChat(chat, userId);

	const pinnedIds = new Set(chat.pinnedMessageIds ?? []);
	const typingText = typingLabel(typingUsers, userId, chat.id);
	const callPeer = directCallPeer(chat, userId);
	const callBusy =
		call.state.phase === "outgoing" ||
		call.state.phase === "incoming" ||
		call.state.phase === "active";
	const groupInCall =
		groupCall.phase === "active" || groupCall.phase === "joining";
	const groupAvailable = groupCallAvailability(chat, groupCall.livekitEnabled);

	const subscreen = renderChatSubscreen({
		groupCall,
		groupCallMinimized,
		onMinimizeGroupCall: () => setGroupCallMinimized(true),
		title,
		settingsOpen,
		chat,
		platform,
		token,
		userId,
		userNick,
		activeThread,
		onCloseSettings: () => setSettingsOpen(false),
		onRemoved: onBack,
		onChatUpdated,
		onCloseThread: clearThread,
	});
	if (subscreen !== null) return subscreen;

	return (
		<KeyboardScreen>
			<ChatHeaderBar
				title={title}
				chat={chat}
				call={call}
				callPeer={callPeer}
				callBusy={callBusy}
				groupAvailable={groupAvailable}
				groupInCall={groupInCall}
				pinnedCount={pinnedIds.size}
				onOpenPins={() => setPinsOpen(true)}
				onGroupCall={() => {
					if (groupInCall) {
						setGroupCallMinimized(false);
					} else {
						void groupCall.join();
					}
				}}
				onBack={onBack}
				onSettings={() => setSettingsOpen(true)}
				t={t}
			/>
			<ChatMessageList
				chatId={chat.id}
				authorAvatarById={avatarByMemberId(chat)}
				messages={messages}
				loading={loading}
				hasMore={hasMore}
				loadingOlder={loadingOlder}
				loadOlder={loadOlder}
				selectedId={selectedId}
				pinnedIds={pinnedIds}
				token={token}
				userId={userId}
				onSelect={setSelectedId}
				onToggleReaction={(message, emoji) => {
					void actions.toggleReaction(message, emoji);
				}}
				onOpenThread={(message) => {
					setSelectedId(null);
					void openThread(message);
				}}
				threadsByParent={threadsByParent}
				focusMessageId={focusMessageId}
				onFocusConsumed={onFocusConsumed}
			/>
			<ChatBottom
				chat={chat}
				platform={platform}
				token={token}
				userId={userId}
				composer={composer}
				actions={actions}
				groupCall={groupCall}
				groupAvailable={groupAvailable}
				groupInCall={groupInCall}
				groupCallMinimized={groupCallMinimized}
				onRestoreGroupCall={() => setGroupCallMinimized(false)}
				canPost={canPost}
				typingText={typingText}
				onTyping={onTyping}
				selectedId={selectedId}
				messages={messages}
				threadsByParent={threadsByParent}
				onOpenThread={(message) => {
					setSelectedId(null);
					void openThread(message);
				}}
				call={call}
				callMinimized={callMinimized}
				onRestoreCall={onRestoreCall}
				incomingSnoozed={incomingSnoozed}
				onRestoreIncoming={onRestoreIncoming}
				onCloseSelected={() => setSelectedId(null)}
				onChatUpdated={onChatUpdated}
			/>
			<PinnedModalSection
				visible={pinsOpen}
				onClose={() => setPinsOpen(false)}
				token={token}
				chat={chat}
				actions={actions}
				onChatUpdated={onChatUpdated}
			/>
		</KeyboardScreen>
	);
}

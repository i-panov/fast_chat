import { groupCallAvailability } from "@fastchat/shared/calls/groupCallAvailability";
import type { Chat, TypingPayload } from "@fastchat/shared/types/api";
import { useEffect } from "react";
import { Alert } from "react-native";
import type { GroupCallBus } from "../../app/hooks/call/groupCallBus.ts";
import type { MobileCall } from "../../app/hooks/call/useMobileCall.ts";
import type { ChatMessage } from "../../app/hooks/useLiveData.ts";
import type { useMobileMessageActions } from "../../app/hooks/useMobileMessageActions.ts";
import { useContactAliases } from "../../app/settings/useContactAliases.ts";
import { translate, useI18n } from "../../i18n/store.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { ChatInfoModal } from "../chatInfo/ChatInfoModal.tsx";
import { KeyboardScreen } from "../common/KeyboardScreen.tsx";
import { ChatMessageList } from "./ChatMessageList.tsx";
import { ChatBottom } from "./parts/ChatBottom.tsx";
import {
	ChatHeaderBar,
	ChatSelectionBar,
	renderChatSubscreen,
} from "./parts/ChatScreenChrome.tsx";
import { useChatLocalBack } from "./parts/hooks/useChatLocalBack.ts";
import { useChatScreenState } from "./parts/hooks/useChatScreenState.ts";
import type { useMessageSelection } from "./parts/hooks/useMessageSelection.ts";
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
		// Clear the pending request after the first attempt so it cannot
		// auto-join later when the user revisits the chat.
		done?.();
		Alert.alert(
			translate("Join group call?"),
			translate(
				"Joining turns on your microphone and camera unless you disable them.",
			),
			[
				{ text: translate("Cancel"), style: "cancel" },
				{
					text: translate("call.join"),
					onPress: () => {
						void join();
					},
				},
			],
		);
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

function isCallBusyPhase(phase: MobileCall["state"]["phase"]): boolean {
	return phase === "outgoing" || phase === "incoming" || phase === "active";
}

function isGroupCallPhase(phase: string): boolean {
	return phase === "active" || phase === "joining";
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

function ChatScreenHeader({
	selection,
	title,
	chat,
	call,
	callPeer,
	callBusy,
	groupAvailable,
	groupInCall,
	pinnedCount,
	onOpenPins,
	onOpenInfo,
	onGroupCall,
	onBack,
	onSettings,
	t,
}: {
	selection: ReturnType<typeof useMessageSelection>;
	title: string;
	chat: Chat;
	call: ChatScreenProps["call"];
	callPeer: ReturnType<typeof directCallPeer>;
	callBusy: boolean;
	groupAvailable: ReturnType<typeof groupCallAvailability>;
	groupInCall: boolean;
	pinnedCount: number;
	onOpenPins: () => void;
	onOpenInfo: () => void;
	onGroupCall: () => void;
	onBack: () => void;
	onSettings: () => void;
	t: ReturnType<typeof useI18n>["t"];
}) {
	if (selection.selectionMode) {
		return (
			<ChatSelectionBar
				count={selection.selectedIds.size}
				onCancel={selection.clearSelection}
				onDelete={selection.confirmDelete}
			/>
		);
	}
	return (
		<ChatHeaderBar
			title={title}
			chat={chat}
			call={call}
			callPeer={callPeer}
			callBusy={callBusy}
			groupAvailable={groupAvailable}
			groupInCall={groupInCall}
			pinnedCount={pinnedCount}
			onOpenPins={onOpenPins}
			onOpenInfo={onOpenInfo}
			onStartSelection={() => selection.startSelection()}
			onGroupCall={onGroupCall}
			onBack={onBack}
			onSettings={onSettings}
			t={t}
		/>
	);
}

// eslint-disable-next-line max-lines-per-function -- the screen wires header, list, composer and modals; splitting would duplicate callback plumbing.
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
	const { aliases } = useContactAliases(token);
	const {
		messages,
		loading,
		hasMore,
		loadingOlder,
		loadOlder,
		actions,
		composer,
		selection,
		activeThread,
		threadsByParent,
		openThread,
		clearThread,
		groupCall,
		selectedId,
		setSelectedId,
		settingsOpen,
		setSettingsOpen,
		groupCallMinimized,
		setGroupCallMinimized,
		pinsOpen,
		setPinsOpen,
		infoOpen,
		setInfoOpen,
	} = useChatScreenState({
		platform,
		chat,
		token,
		userId,
		userNick,
		onTyping,
		groupCallBus,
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
	const canPost = canPostInChat(chat, userId);
	const pinnedIds = new Set(chat.pinnedMessageIds ?? []);
	const typingText = typingLabel(typingUsers, userId, chat.id);
	const callPeer = directCallPeer(chat, userId);
	const callBusy = isCallBusyPhase(call.state.phase);
	const groupInCall = isGroupCallPhase(groupCall.phase);
	const groupAvailable = groupCallAvailability(chat, groupCall.livekitEnabled);
	useChatLocalBack({
		settingsOpen,
		onCloseSettings: () => setSettingsOpen(false),
		threadOpen: activeThread !== null,
		onCloseThread: clearThread,
		selection,
		selectedId,
		onCloseSelected: () => setSelectedId(null),
		pinsOpen,
		onClosePins: () => setPinsOpen(false),
		infoOpen,
		onCloseInfo: () => setInfoOpen(false),
	});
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
			<ChatScreenHeader
				selection={selection}
				title={title}
				chat={chat}
				call={call}
				callPeer={callPeer}
				callBusy={callBusy}
				groupAvailable={groupAvailable}
				groupInCall={groupInCall}
				pinnedCount={pinnedIds.size}
				onOpenPins={() => setPinsOpen(true)}
				onOpenInfo={() => setInfoOpen(true)}
				onGroupCall={() => {
					if (groupInCall) {
						setGroupCallMinimized(false);
						return;
					}
					Alert.alert(
						t("Join group call?"),
						t(
							"Joining turns on your microphone and camera unless you disable them.",
						),
						[
							{ text: t("Cancel"), style: "cancel" },
							{
								text: t("call.join"),
								onPress: () => {
									void groupCall.join();
								},
							},
						],
					);
				}}
				onBack={onBack}
				onSettings={() => setSettingsOpen(true)}
				t={t}
			/>
			<ChatMessageList
				chatId={chat.id}
				authorAvatarById={avatarByMemberId(chat)}
				contactAliases={aliases}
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
				selectionMode={selection.selectionMode}
				selectedIds={selection.selectedIds}
				onToggleSelect={selection.toggle}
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
				onStartSelection={(messageId) => selection.startSelection(messageId)}
				onCloseSelected={() => setSelectedId(null)}
				onChatUpdated={onChatUpdated}
			/>
			<ChatInfoModal
				visible={infoOpen}
				onClose={() => setInfoOpen(false)}
				chat={chat}
				messages={messages}
				userId={userId}
				token={token}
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

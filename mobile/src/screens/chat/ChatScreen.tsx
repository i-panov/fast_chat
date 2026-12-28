/* eslint-disable max-lines -- chat screen owns subscriptions, call switching and modals. */
import { callAvailability } from "@fastchat/shared/calls/callAvailability";
import {
	type CallSwitchTarget,
	confirmCallSwitchAction,
	requestDirectCallAction,
	requestGroupCallAction,
} from "@fastchat/shared/calls/callSwitch";
import { groupCallAvailability } from "@fastchat/shared/calls/groupCallAvailability";
import { canPinChat } from "@fastchat/shared/chat/permissions";
import type { Chat, TypingPayload } from "@fastchat/shared/types/api";
import { memberStatus } from "@fastchat/shared/utils/chat";
import { activeInlineKeyboard } from "@fastchat/shared/utils/inlineKeyboard";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import type { MobileCall } from "../../app/hooks/call/useMobileCall.ts";
import type { MobileGroupCall } from "../../app/hooks/call/useMobileGroupCall.ts";
import type { ChatMessage } from "../../app/hooks/useLiveData.ts";
import type { useMobileMessageActions } from "../../app/hooks/useMobileMessageActions.ts";
import { useContactAliases } from "../../app/settings/useContactAliases.ts";
import { translate, useI18n } from "../../i18n/store.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { colors } from "../../platform/theme.ts";
import { ChatInfoModal } from "../chatInfo/ChatInfoModal.tsx";
import { KeyboardScreen } from "../common/KeyboardScreen.tsx";
import { ChatMessageList } from "./ChatMessageList.tsx";
import { InlineKeyboard } from "./InlineKeyboard.tsx";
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
	online: boolean;
	call: MobileCall;
	groupCall: MobileGroupCall;
	groupJoinRequest?: string | null;
	onGroupJoinRequestDone?: () => void;
	focusMessageId?: string | null;
	onFocusConsumed?: () => void;
	onRestoreGroupCall?: () => void;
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
	canUnpin: boolean;
	aliases: Record<string, string>;
	onChatUpdated?: (chat: Chat) => void;
}) {
	return (
		<PinnedMessagesModal
			visible={props.visible}
			onClose={props.onClose}
			token={props.token}
			chat={props.chat}
			canUnpin={props.canUnpin}
			aliases={props.aliases}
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
	subtitle,
	chat,
	callPeer,
	callBusy,
	online,
	groupAvailable,
	groupInCall,
	pinnedCount,
	canPin,
	onOpenPins,
	onOpenInfo,
	onDirectCall,
	onGroupCall,
	onBack,
	onSettings,
	t,
}: {
	selection: ReturnType<typeof useMessageSelection>;
	title: string;
	subtitle?: string;
	chat: Chat;
	callPeer: ReturnType<typeof directCallPeer>;
	callBusy: boolean;
	online: boolean;
	groupAvailable: ReturnType<typeof groupCallAvailability>;
	groupInCall: boolean;
	pinnedCount: number;
	canPin: boolean;
	onOpenPins: () => void;
	onOpenInfo: () => void;
	onDirectCall: () => void;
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
			subtitle={subtitle}
			chat={chat}
			callPeer={callPeer}
			callBusy={callBusy}
			online={online}
			groupAvailable={groupAvailable}
			groupInCall={groupInCall}
			pinnedCount={pinnedCount}
			canPin={canPin}
			onOpenPins={onOpenPins}
			onOpenInfo={onOpenInfo}
			onStartSelection={() => selection.startSelection()}
			onDirectCall={onDirectCall}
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
	online,
	call,
	groupCall,
	groupJoinRequest = null,
	onGroupJoinRequestDone,
	focusMessageId = null,
	onFocusConsumed,
	onRestoreGroupCall,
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
		selectedId,
		setSelectedId,
		settingsOpen,
		setSettingsOpen,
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
	});
	const joinGroupCall = useCallback(
		() =>
			groupCall.join(
				chat.id,
				chat.members.map((member) => member.id),
				title,
			),
		[chat.id, chat.members, groupCall.join, title],
	);
	useGroupJoinRequest(
		groupJoinRequest,
		chat.id,
		groupCall.phase,
		joinGroupCall,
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
	const activeKeyboard = useMemo(
		() => activeInlineKeyboard(messages),
		[messages],
	);
	const pinnedIds = new Set(chat.pinnedMessageIds ?? []);
	const typingText = typingLabel(typingUsers, userId, chat.id);
	const callPeer = directCallPeer(chat, userId);
	const canPin = canPinChat(chat, userId);
	let subtitle: string | undefined;
	if (chat.type === "group" || chat.type === "channel") {
		subtitle = t("chat.membersCount", { count: chat.members.length });
	} else if (chat.type === "private" && chat.isBotChat === true) {
		subtitle = `${t("chat.botBadge")} · ${t(
			chat.botEncryptionMode === "e2ee" ? "chat.botE2EE" : "chat.botPlaintext",
		)}`;
	} else if (callPeer !== undefined) {
		subtitle = memberStatus(callPeer);
	}
	const callBusy = isCallBusyPhase(call.state.phase);
	const groupInCall = isGroupCallPhase(groupCall.phase);
	const groupAvailable = groupCallAvailability(chat, groupCall.livekitEnabled);
	const otherCall = callAvailability({
		activeChatId: null,
		call: call.state,
		groupCall,
	}).otherCall;
	const [switchTarget, setSwitchTarget] = useState<CallSwitchTarget | null>(
		null,
	);
	const confirmJoinGroupCall = useCallback(() => {
		Alert.alert(
			t("Join group call?"),
			t("Joining turns on your microphone and camera unless you disable them."),
			[
				{ text: t("Cancel"), style: "cancel" },
				{
					text: t("call.join"),
					onPress: () => {
						void joinGroupCall();
					},
				},
			],
		);
	}, [joinGroupCall, t]);
	const requestDirectCall = useCallback(() => {
		requestDirectCallAction({
			chatId: chat.id,
			otherCall,
			setSwitchTarget,
			startCall: call.start,
		});
	}, [call.start, chat.id, otherCall]);
	const requestGroupCall = useCallback(() => {
		if (groupInCall) {
			onRestoreGroupCall?.();
			return;
		}
		if (otherCall !== "none") {
			requestGroupCallAction({
				otherCall,
				activeChatId: chat.id,
				setSwitchTarget,
				joinGroupCall,
			});
			return;
		}
		confirmJoinGroupCall();
	}, [
		chat.id,
		confirmJoinGroupCall,
		groupInCall,
		joinGroupCall,
		onRestoreGroupCall,
		otherCall,
	]);
	useEffect(() => {
		if (switchTarget === null) return;
		const target = switchTarget;
		Alert.alert(
			t("call.switchTitle"),
			t(
				target.kind === "direct"
					? "call.switchToDirectConfirm"
					: "call.switchConfirm",
			),
			[
				{
					text: t("call.cancel"),
					style: "cancel",
					onPress: () => setSwitchTarget(null),
				},
				{
					text: t(
						target.kind === "direct"
							? "call.switchToDirectAction"
							: "call.switchConfirmAction",
					),
					style: "destructive",
					onPress: () => {
						void confirmCallSwitchAction({
							target,
							otherCall,
							setSwitchTarget,
							hangupCall: call.hangup,
							leaveGroupCall: groupCall.leave,
							joinGroupCall,
							startCall: call.start,
						});
					},
				},
			],
			{ cancelable: false },
		);
	}, [
		call.hangup,
		call.start,
		groupCall.leave,
		joinGroupCall,
		otherCall,
		switchTarget,
		t,
	]);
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
				subtitle={subtitle}
				chat={chat}
				callPeer={callPeer}
				callBusy={callBusy}
				online={online}
				groupAvailable={groupAvailable}
				groupInCall={groupInCall}
				pinnedCount={pinnedIds.size}
				canPin={canPin}
				onOpenPins={() => setPinsOpen(true)}
				onOpenInfo={() => setInfoOpen(true)}
				onDirectCall={requestDirectCall}
				onGroupCall={requestGroupCall}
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
				onJoinGroupCall={requestGroupCall}
				canJoinGroupCall={online && (groupAvailable.available || groupInCall)}
				threadsByParent={threadsByParent}
				focusMessageId={focusMessageId}
				onFocusConsumed={onFocusConsumed}
				selectionMode={selection.selectionMode}
				selectedIds={selection.selectedIds}
				onToggleSelect={selection.toggle}
				suppressInlineKeyboardId={activeKeyboard?.messageId ?? null}
			/>
			{activeKeyboard !== null ? (
				<View style={styles.botKeyboardPanel}>
					<InlineKeyboard
						token={token}
						chatId={chat.id}
						messageId={activeKeyboard.messageId}
						markup={activeKeyboard.markup}
					/>
				</View>
			) : null}
			<ChatBottom
				chat={chat}
				platform={platform}
				token={token}
				userId={userId}
				composer={composer}
				actions={actions}
				title={title}
				groupCall={groupCall}
				groupAvailable={groupAvailable}
				groupInCall={groupInCall}
				onJoinGroupCall={requestGroupCall}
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
				canUnpin={canPin}
				aliases={aliases}
				onChatUpdated={onChatUpdated}
			/>
		</KeyboardScreen>
	);
}

const styles = StyleSheet.create({
	botKeyboardPanel: {
		backgroundColor: colors.surface,
		borderTopWidth: 1,
		borderTopColor: colors.border,
		paddingHorizontal: 12,
		paddingBottom: 6,
	},
});

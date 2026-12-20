import { Ionicons } from "@expo/vector-icons";
import { groupCallAvailability } from "@fastchat/shared/calls/groupCallAvailability";
import type { Chat, TypingPayload } from "@fastchat/shared/types/api";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { GroupCallBus } from "../../app/hooks/call/groupCallBus.ts";
import type { MobileCall } from "../../app/hooks/call/useMobileCall.ts";
import { useMobileGroupCall } from "../../app/hooks/call/useMobileGroupCall.ts";
import { useChatComposerState } from "../../app/hooks/useChatComposerState.ts";
import { useChatMessages } from "../../app/hooks/useLiveData.ts";
import { useMobileMessageActions } from "../../app/hooks/useMobileMessageActions.ts";
import {
	useMarkLoadedAsRead,
	useMobileReadStatuses,
} from "../../app/hooks/useMobileReadStatuses.ts";
import { useMobileThreadOpener } from "../../app/hooks/useMobileThreadOpener.ts";
import { useI18n } from "../../i18n/store.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { GroupCallScreen } from "../call/GroupCallScreen.tsx";
import { KeyboardScreen } from "../common/KeyboardScreen.tsx";
import { ChannelSettingsScreen } from "../settings/ChannelSettingsScreen.tsx";
import { GroupSettingsScreen } from "../settings/GroupSettingsScreen.tsx";
import { ChatMessageList } from "./ChatMessageList.tsx";
import { ChatBottom } from "./parts/ChatBottom.tsx";
import { ThreadScreen } from "./ThreadScreen.tsx";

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
}

function avatarByMemberId(chat: Chat): Map<string, string | undefined> {
	return new Map(chat.members.map((m) => [m.id, m.avatarUrl]));
}

function groupCallButtonLabel(
	t: ReturnType<typeof useI18n>["t"],
	groupInCall: boolean,
	available: boolean,
	reason: string | null,
): string {
	if (groupInCall) return t("call.return");
	if (reason === "bot") return t("call.error.botMember");
	if (!available) return t("call.error.livekitDown");
	return t("call.join");
}

function ChatHeaderBar({
	title,
	chat,
	call,
	callPeer,
	callBusy,
	groupAvailable,
	groupInCall,
	onGroupCall,
	onBack,
	onSettings,
	t,
}: {
	title: string;
	chat: Chat;
	call: MobileCall;
	callPeer: { id: string } | undefined;
	callBusy: boolean;
	groupAvailable: ReturnType<typeof groupCallAvailability>;
	groupInCall: boolean;
	onGroupCall: () => void;
	onBack: () => void;
	onSettings: () => void;
	t: ReturnType<typeof useI18n>["t"];
}) {
	return (
		<View style={styles.header}>
			<Pressable style={styles.backButton} onPress={onBack}>
				<Text style={styles.backText}>{t("‹ Back")}</Text>
			</Pressable>
			<Text style={styles.title} numberOfLines={1}>
				{title}
			</Text>
			{callPeer !== undefined ? (
				<Pressable
					testID="call-start"
					style={styles.headerButton}
					disabled={callBusy || groupInCall}
					accessibilityLabel={t("call.start")}
					onPress={() => {
						void call.start(chat.id);
					}}
				>
					<Ionicons
						name="call-outline"
						size={20}
						color={callBusy || groupInCall ? "#5c636a" : "#7aa2ff"}
					/>
				</Pressable>
			) : null}
			{chat.type === "group" ? (
				<Pressable
					testID="group-call-start"
					style={styles.headerButton}
					disabled={callBusy || (!groupInCall && !groupAvailable.available)}
					accessibilityLabel={groupCallButtonLabel(
						t,
						groupInCall,
						groupAvailable.available,
						groupAvailable.reason,
					)}
					onPress={onGroupCall}
				>
					<Ionicons
						name="call-outline"
						size={20}
						color={
							groupInCall
								? "#51cf66"
								: callBusy || !groupAvailable.available
									? "#5c636a"
									: "#7aa2ff"
						}
					/>
				</Pressable>
			) : null}
			{chat.type === "group" || chat.type === "channel" ? (
				<Pressable style={styles.headerButton} onPress={onSettings}>
					<Text style={styles.headerButtonText}>{t("Settings")}</Text>
				</Pressable>
			) : null}
		</View>
	);
}

function ChatSettingsSubscreen(props: {
	chat: Chat;
	platform: MobilePlatform;
	token: string;
	userId: string;
	onBack: () => void;
	onRemoved: () => void;
	onChatUpdated?: (chat: Chat) => void;
}) {
	if (props.chat.type === "group") {
		return (
			<GroupSettingsScreen
				key={props.chat.id}
				platform={props.platform}
				chat={props.chat}
				token={props.token}
				userId={props.userId}
				onBack={props.onBack}
				onRemoved={props.onRemoved}
				onChatUpdated={props.onChatUpdated}
			/>
		);
	}
	return (
		<ChannelSettingsScreen
			key={props.chat.id}
			platform={props.platform}
			chat={props.chat}
			token={props.token}
			userId={props.userId}
			onBack={props.onBack}
			onRemoved={props.onRemoved}
			onChatUpdated={props.onChatUpdated}
		/>
	);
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
	const { activeThread, openThread, clearThread } = useMobileThreadOpener({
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
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [groupCallMinimized, setGroupCallMinimized] = useState(false);
	const canPost =
		chat.type !== "channel" ||
		chat.ownerId === userId ||
		chat.myRole === "owner" ||
		chat.myRole === "admin";

	const selectedMessage =
		selectedId === null
			? null
			: (messages.find((message) => message.id === selectedId) ?? null);
	const pinnedIds = new Set(chat.pinnedMessageIds ?? []);
	const typingNames = (typingUsers?.[chat.id] ?? [])
		.filter((user) => user.userId !== userId)
		.map((user) => user.nick);
	const typingText =
		typingNames.length > 0 ? `${typingNames.join(", ")} typing…` : null;
	const callPeer =
		chat.type === "private"
			? chat.members.find((member) => member.id !== userId)
			: undefined;
	const callBusy =
		call.state.phase === "outgoing" ||
		call.state.phase === "incoming" ||
		call.state.phase === "active";
	const groupInCall =
		groupCall.phase === "active" || groupCall.phase === "joining";
	const groupAvailable = groupCallAvailability(chat, groupCall.livekitEnabled);

	if (groupCall.phase === "active" && !groupCallMinimized) {
		return (
			<GroupCallScreen
				groupCall={groupCall}
				title={title}
				onMinimize={() => setGroupCallMinimized(true)}
			/>
		);
	}

	if (settingsOpen && (chat.type === "group" || chat.type === "channel")) {
		return (
			<ChatSettingsSubscreen
				chat={chat}
				platform={platform}
				token={token}
				userId={userId}
				onBack={() => setSettingsOpen(false)}
				onRemoved={onBack}
				onChatUpdated={onChatUpdated}
			/>
		);
	}

	if (activeThread !== null) {
		return (
			<ThreadScreen
				platform={platform}
				chatId={chat.id}
				threadId={activeThread.id}
				parent={activeThread.parent}
				token={token}
				userId={userId}
				userNick={userNick}
				onBack={clearThread}
			/>
		);
	}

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
				selectedMessage={selectedMessage}
				onCloseSelected={() => setSelectedId(null)}
				onChatUpdated={onChatUpdated}
			/>
		</KeyboardScreen>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: "#0f1115" },
	header: {
		flexDirection: "row",
		alignItems: "center",
		paddingHorizontal: 12,
		paddingVertical: 12,
		borderBottomWidth: 1,
		borderBottomColor: "#222632",
		gap: 8,
	},
	backButton: { paddingVertical: 4, paddingRight: 6 },
	backText: { color: "#7aa2ff", fontSize: 16 },
	title: { color: "#f4f6fb", fontSize: 18, fontWeight: "700", flex: 1 },
	headerButton: {
		backgroundColor: "#1f2430",
		borderRadius: 8,
		paddingHorizontal: 10,
		paddingVertical: 7,
	},
	headerButtonText: { color: "#cdd5e4", fontSize: 12, fontWeight: "600" },
});

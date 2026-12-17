import type { Chat, TypingPayload } from "@fastchat/shared/types/api";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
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
import { KeyboardScreen } from "../common/KeyboardScreen.tsx";
import { ChannelSettingsScreen } from "../settings/ChannelSettingsScreen.tsx";
import { GroupSettingsScreen } from "../settings/GroupSettingsScreen.tsx";
import { ChatComposer } from "./ChatComposer.tsx";
import { ChatMessageList } from "./ChatMessageList.tsx";
import { ForwardModal } from "./ForwardModal.tsx";
import { LocationModal } from "./LocationModal.tsx";
import { SelectedMessageActions } from "./SelectedMessageActions.tsx";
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
}

function avatarByMemberId(chat: Chat): Map<string, string | undefined> {
	return new Map(chat.members.map((m) => [m.id, m.avatarUrl]));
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
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [locationOpen, setLocationOpen] = useState(false);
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

	if (settingsOpen && chat.type === "group") {
		return (
			<GroupSettingsScreen
				key={chat.id}
				platform={platform}
				chat={chat}
				token={token}
				userId={userId}
				onBack={() => setSettingsOpen(false)}
				onRemoved={onBack}
				onChatUpdated={onChatUpdated}
			/>
		);
	}

	if (settingsOpen && chat.type === "channel") {
		return (
			<ChannelSettingsScreen
				key={chat.id}
				platform={platform}
				chat={chat}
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
			<View style={styles.header}>
				<Pressable style={styles.backButton} onPress={onBack}>
					<Text style={styles.backText}>{t("‹ Back")}</Text>
				</Pressable>
				<Text style={styles.title} numberOfLines={1}>
					{title}
				</Text>
				{chat.type === "group" || chat.type === "channel" ? (
					<Pressable
						style={styles.headerButton}
						onPress={() => setSettingsOpen(true)}
					>
						<Text style={styles.headerButtonText}>{t("Settings")}</Text>
					</Pressable>
				) : null}
			</View>
			<ChatMessageList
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
			<SelectedMessageActions
				message={selectedMessage}
				chat={chat}
				userId={userId}
				composer={composer}
				actions={actions}
				onClose={() => setSelectedId(null)}
				onChatUpdated={onChatUpdated}
			/>
			{composer.error !== null ? (
				<Text style={styles.error}>{composer.error}</Text>
			) : null}
			{canPost ? (
				<ChatComposer
					text={composer.text}
					onChangeText={composer.handleTextChange}
					onSend={() => {
						void composer.send();
					}}
					sending={composer.sending}
					placeholder={t("input.placeholder")}
					editing={composer.editing !== null}
					onCancelEdit={composer.cancelEdit}
					replyTo={composer.replyTo}
					onCancelReply={composer.cancelReply}
					typingText={typingText}
					onBlur={() => onTyping?.(chat.id, false)}
					onAttachLocation={() => setLocationOpen(true)}
					pendingLocation={composer.pendingLocation}
					onClearLocation={() => composer.setPendingLocation(null)}
					pendingFiles={composer.pendingFiles}
					onPickFiles={(kind) => {
						void composer.pickFiles(kind);
					}}
					onRemoveFile={composer.removePendingFile}
					canSend={composer.canSend}
				/>
			) : (
				<Text style={styles.readOnly}>
					{t("Only channel admins can post here.")}
				</Text>
			)}
			<LocationModal
				visible={locationOpen}
				onClose={() => setLocationOpen(false)}
				onPick={(location) => composer.setPendingLocation(location)}
			/>
			<ForwardModal
				visible={composer.forwarding !== null}
				platform={platform}
				userId={userId}
				onClose={() => composer.setForwarding(null)}
				onForward={async (targetChatId) => {
					const target = composer.forwarding;
					if (target === null) return false;
					return actions.forward(target, targetChatId);
				}}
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
	error: { color: "#ff8a8a", fontSize: 12, paddingHorizontal: 12 },
	readOnly: {
		color: "#8f98ab",
		fontSize: 13,
		textAlign: "center",
		padding: 14,
		borderTopWidth: 1,
		borderTopColor: "#222632",
	},
});

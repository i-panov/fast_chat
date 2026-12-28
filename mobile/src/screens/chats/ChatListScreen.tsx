/* eslint-disable max-lines -- chat list owns rows, previews and actions. */
import { Ionicons } from "@expo/vector-icons";
import { deleteChatAction } from "@fastchat/shared/chat/chatPageActions";
import { canDeleteChat } from "@fastchat/shared/chat/permissions";
import { toggleChatPin } from "@fastchat/shared/chat/pin";
import { runSync } from "@fastchat/shared/sync/syncEngine";
import type { Chat } from "@fastchat/shared/types/api";
import { chatTitleWithAliases } from "@fastchat/shared/utils/aliases";
import { formatChatTime } from "@fastchat/shared/utils/chat";
import { markdownPreview } from "@fastchat/shared/utils/markdownPreview";
import { useMemo, useState } from "react";
import {
	ActivityIndicator,
	Alert,
	FlatList,
	Pressable,
	RefreshControl,
	StyleSheet,
	Text,
	View,
} from "react-native";
import type { MobileCall } from "../../app/hooks/call/useMobileCall.ts";
import { useChatPreviews, useChats } from "../../app/hooks/useLiveData.ts";
import type { MobileSessionController } from "../../app/MobileSession.ts";
import { useContactAliases } from "../../app/settings/useContactAliases.ts";
import { translate, useI18n } from "../../i18n/store.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { colors, fontSizes, radii, spacing } from "../../platform/theme.ts";
import { IncomingCallBanner } from "../call/IncomingCallBanner.tsx";
import { MobileAvatar } from "../common/MobileAvatar.tsx";
import { ChatListActionSheet } from "./ChatListActionSheet.tsx";

interface ChatListScreenProps {
	platform: MobilePlatform;
	session: MobileSessionController;
	userId: string;
	nick: string;
	onOpenChat: (chat: Chat) => void;
	onSearch: () => void;
	onNewChat: () => void;
	onProfile: () => void;
	syncState: "idle" | "syncing" | "error";
	online: boolean;
	incomingCall?: MobileCall;
	onRestoreIncoming?: () => void;
}

function previewBody(
	last: NonNullable<Chat["lastMessage"]>,
	preview: { text?: string; kind?: string } | undefined,
): string {
	if (last.encrypted) {
		if (preview?.text !== undefined) return markdownPreview(preview.text);
		if (preview?.kind !== undefined) {
			switch (preview.kind) {
				case "photo":
					return translate("Photo");
				case "video":
					return translate("Video");
				case "audio":
					return translate("Audio");
				case "file":
					return translate("File");
				case "location":
					return translate("Location");
			}
		}
		return translate("Encrypted message");
	}
	switch (last.kind) {
		case "text": {
			const text = markdownPreview(last.text ?? "");
			return text === "" ? translate("Message") : text;
		}
		case "photo":
			return translate("Photo");
		case "video":
			return translate("Video");
		case "audio":
			return translate("Audio");
		case "file":
			return translate("File");
		case "location":
			return translate("Location");
		default:
			return translate("Message");
	}
}

function previewOf(
	chat: Chat,
	preview: { text?: string; kind?: string } | undefined,
	userId: string,
): string {
	const last = chat.lastMessage;
	if (last === undefined) return translate("No messages yet");
	const body = previewBody(last, preview);
	const prefix =
		last.fromId === userId
			? translate("chat.you")
			: chat.type === "group" || chat.type === "channel"
				? (() => {
						const member = chat.members.find((item) => item.id === last.fromId);
						return member?.displayName ?? member?.nick ?? "";
					})()
				: "";
	return prefix === "" ? body : `${prefix}: ${body}`;
}

function previewKind(
	item: Chat,
	preview: { text?: string; kind?: string } | undefined,
): string | undefined {
	const last = item.lastMessage;
	if (last === undefined) return undefined;
	if (last.encrypted) return preview?.kind;
	return last.kind;
}

function previewIconName(
	kind: string | undefined,
): React.ComponentProps<typeof Ionicons>["name"] | null {
	switch (kind) {
		case "photo":
			return "image-outline";
		case "video":
			return "videocam-outline";
		case "audio":
			return "musical-notes-outline";
		case "file":
			return "document-text-outline";
		case "location":
			return "location-outline";
		default:
			return null;
	}
}

function HeaderAction({
	icon,
	label,
	onPress,
	primary = false,
}: {
	icon: React.ComponentProps<typeof Ionicons>["name"];
	label: string;
	onPress: () => void;
	primary?: boolean;
}) {
	return (
		<Pressable
			style={({ pressed }) => [
				styles.iconButton,
				primary ? styles.iconButtonPrimary : null,
				pressed && styles.pressed,
			]}
			accessibilityRole="button"
			accessibilityLabel={label}
			hitSlop={6}
			onPress={onPress}
		>
			<Ionicons name={icon} size={20} color={primary ? "#fff" : colors.text} />
		</Pressable>
	);
}

function ChatRow({
	item,
	preview,
	userId,
	aliases,
	titleCounts,
	token,
	onOpen,
	onLongPress,
}: {
	item: Chat;
	preview: { text?: string; kind?: string } | undefined;
	userId: string;
	aliases: Record<string, string>;
	titleCounts: Map<string, number>;
	token: string | undefined;
	onOpen: () => void;
	onLongPress: () => void;
}) {
	const title = chatTitleWithAliases(item, userId, aliases);
	const duplicateDomain =
		item.type === "private" && (titleCounts.get(title) ?? 0) > 1
			? (item.members
					.find((member) => member.id !== userId)
					?.id.split(":")
					.slice(1)
					.join(":") ?? "")
			: "";
	const displayTitle = duplicateDomain
		? `${title} · ${duplicateDomain}`
		: title;
	const mediaIcon = previewIconName(previewKind(item, preview));
	const pinned = item.pinnedAt !== undefined && item.pinnedAt !== null;
	const otherMember =
		item.type === "private"
			? item.members.find((member) => member.id !== userId)
			: undefined;
	const online = otherMember?.online === true;
	return (
		<Pressable
			style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
			accessibilityRole="button"
			accessibilityLabel={title}
			onPress={onOpen}
			onLongPress={onLongPress}
			delayLongPress={350}
		>
			<View style={styles.avatarWrap}>
				<MobileAvatar
					avatarUrl={
						item.type === "private" ? otherMember?.avatarUrl : item.avatarUrl
					}
					token={token}
					label={title}
					size={48}
				/>
				{online ? <View style={styles.onlineDot} /> : null}
			</View>
			<View style={styles.rowBody}>
				<View style={styles.rowTop}>
					<Text style={styles.chatName} numberOfLines={1}>
						{displayTitle}
					</Text>
					{item.type === "channel" ? (
						<Ionicons
							name="megaphone-outline"
							size={13}
							color={colors.muted}
							style={styles.channelIcon}
						/>
					) : null}
					<Text style={styles.time}>
						{formatChatTime(item.lastMessage?.createdAt ?? item.createdAt)}
					</Text>
				</View>
				<View style={styles.rowTop}>
					{mediaIcon !== null ? (
						<Ionicons
							name={mediaIcon}
							size={14}
							color={colors.muted}
							style={styles.previewIcon}
						/>
					) : null}
					<Text style={styles.preview} numberOfLines={1}>
						{previewOf(item, preview, userId)}
					</Text>
					{item.activeGroupCall !== undefined ? (
						<Text style={styles.callBadge}>{translate("call.inProgress")}</Text>
					) : null}
					{pinned ? <Text style={styles.pinMark}>📌</Text> : null}
					{(item.mentionCount ?? 0) > 0 ? (
						<View style={styles.mentionBadge}>
							<Text style={styles.badgeText}>@</Text>
						</View>
					) : null}
					{(item.unreadCount ?? 0) > 0 ? (
						<View style={styles.badge}>
							<Text style={styles.badgeText}>{item.unreadCount}</Text>
						</View>
					) : null}
				</View>
			</View>
		</Pressable>
	);
}

// eslint-disable-next-line max-lines-per-function -- screen composes multiple sections and callbacks.
export function ChatListScreen({
	platform,
	session,
	userId,
	nick,
	onOpenChat,
	onSearch,
	onNewChat,
	onProfile,
	syncState,
	online,
	incomingCall,
	onRestoreIncoming,
}: ChatListScreenProps) {
	const { t } = useI18n();
	const { chats, loading } = useChats(platform, userId);
	const previews = useChatPreviews(platform, chats, userId);
	const token = session.getSnapshot().activeAccount?.token;
	const { aliases } = useContactAliases(token);
	const titleCounts = useMemo(() => {
		const counts = new Map<string, number>();
		for (const chat of chats) {
			const title = chatTitleWithAliases(chat, userId, aliases);
			counts.set(title, (counts.get(title) ?? 0) + 1);
		}
		return counts;
	}, [aliases, chats, userId]);
	const [pinningId, setPinningId] = useState<string | null>(null);
	const [pinError, setPinError] = useState<string | null>(null);
	const [menuChat, setMenuChat] = useState<Chat | null>(null);
	const [refreshing, setRefreshing] = useState(false);

	async function togglePin(chat: Chat): Promise<void> {
		if (token === undefined || pinningId !== null) return;
		setPinningId(chat.id);
		setPinError(null);
		try {
			await toggleChatPin(token, chat);
		} catch (err) {
			setPinError(err instanceof Error ? err.message : t("Pin failed"));
		} finally {
			setPinningId(null);
		}
	}

	async function refreshChats(): Promise<void> {
		if (refreshing) return;
		setRefreshing(true);
		try {
			await runSync();
		} finally {
			setRefreshing(false);
		}
	}

	const syncLabel = !online
		? t("sync.offline")
		: syncState === "syncing"
			? t("sync.syncing")
			: syncState === "error"
				? t("sync.error")
				: t("sync.online");

	return (
		<View style={styles.root}>
			{incomingCall !== undefined ? (
				<IncomingCallBanner call={incomingCall} onRestore={onRestoreIncoming} />
			) : null}
			<View style={styles.header}>
				<View style={styles.headerText}>
					<Text style={styles.title}>{t("Chats")}</Text>
					<View style={styles.subtitleRow}>
						<View
							style={[
								styles.syncDot,
								!online
									? styles.syncDotOffline
									: syncState === "error"
										? styles.syncDotError
										: syncState === "syncing"
											? styles.syncDotSyncing
											: styles.syncDotOnline,
							]}
						/>
						<Text style={styles.subtitle} numberOfLines={1}>
							{nick} · {syncLabel}
						</Text>
					</View>
				</View>
				<View style={styles.headerActions}>
					<HeaderAction
						icon="add"
						label={t("New chat")}
						primary
						onPress={onNewChat}
					/>
					<HeaderAction
						icon="search-outline"
						label={t("Search")}
						onPress={onSearch}
					/>
					<Pressable
						style={({ pressed }) => [
							styles.iconButton,
							pressed && styles.pressed,
						]}
						accessibilityRole="button"
						accessibilityLabel={t("Profile")}
						hitSlop={6}
						onPress={onProfile}
					>
						<Ionicons
							name="person-circle-outline"
							size={22}
							color={colors.text}
						/>
					</Pressable>
				</View>
			</View>
			{pinError !== null ? (
				<Text style={styles.pinError}>{pinError}</Text>
			) : null}
			{loading ? (
				<ActivityIndicator style={styles.loader} color={colors.accent} />
			) : (
				<FlatList
					data={chats}
					keyExtractor={(chat) => chat.id}
					contentContainerStyle={styles.list}
					refreshControl={
						<RefreshControl
							refreshing={refreshing}
							onRefresh={() => {
								void refreshChats();
							}}
							colors={[colors.accent]}
							tintColor={colors.accent}
							progressBackgroundColor={colors.surface}
						/>
					}
					ListEmptyComponent={
						<View style={styles.empty}>
							<View style={styles.emptyIcon}>
								<Ionicons
									name="chatbubbles-outline"
									size={26}
									color={colors.accent}
								/>
							</View>
							<Text style={styles.emptyTitle}>{t("No chats yet")}</Text>
							<Text style={styles.emptyHint}>
								{t("Pull to refresh chats or create a new chat.")}
							</Text>
						</View>
					}
					renderItem={({ item }) => (
						<ChatRow
							item={item}
							preview={
								item.lastMessage === undefined
									? undefined
									: previews.get(item.lastMessage.id)
							}
							userId={userId}
							aliases={aliases}
							titleCounts={titleCounts}
							token={token}
							onOpen={() => onOpenChat(item)}
							onLongPress={() => setMenuChat(item)}
						/>
					)}
				/>
			)}
			<ChatListActionSheet
				chat={menuChat}
				userId={userId}
				pinned={menuChat?.pinnedAt !== undefined && menuChat.pinnedAt !== null}
				pinning={pinningId !== null}
				canDelete={menuChat !== null && canDeleteChat(menuChat, userId)}
				onPin={() => {
					if (menuChat === null) return;
					const target = menuChat;
					setMenuChat(null);
					void togglePin(target);
				}}
				onDelete={() => {
					if (menuChat === null || token === undefined) return;
					const target = menuChat;
					setMenuChat(null);
					Alert.alert(
						t("chat.deleteChatTitle"),
						t("chat.deleteChatConfirm", {
							title: chatTitleWithAliases(target, userId, aliases),
						}),
						[
							{ text: t("Cancel"), style: "cancel" },
							{
								text: t("chat.deleteChat"),
								style: "destructive",
								onPress: () => {
									setPinError(null);
									void deleteChatAction(token, target).catch((err: unknown) => {
										setPinError(
											err instanceof Error
												? err.message
												: t("chat.deleteChatFailed"),
										);
									});
								},
							},
						],
					);
				}}
				onClose={() => setMenuChat(null)}
			/>
		</View>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: colors.bg },
	header: {
		flexDirection: "row",
		alignItems: "center",
		paddingHorizontal: spacing.lg,
		paddingTop: spacing.md,
		paddingBottom: spacing.md,
		gap: spacing.sm,
		borderBottomWidth: 1,
		borderBottomColor: colors.borderSoft,
	},
	headerText: { flex: 1, minWidth: 0 },
	title: { color: colors.text, fontSize: fontSizes.title, fontWeight: "700" },
	subtitleRow: {
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		marginTop: 2,
	},
	syncDot: { width: 7, height: 7, borderRadius: radii.pill },
	syncDotOnline: { backgroundColor: colors.success },
	syncDotSyncing: { backgroundColor: colors.accent },
	syncDotError: { backgroundColor: colors.danger },
	syncDotOffline: { backgroundColor: colors.mutedSoft },
	subtitle: { color: colors.mutedSoft, fontSize: fontSizes.xs, flexShrink: 1 },
	headerActions: { flexDirection: "row", alignItems: "center", gap: 6 },
	iconButton: {
		width: 40,
		height: 40,
		borderRadius: radii.pill,
		alignItems: "center",
		justifyContent: "center",
		backgroundColor: colors.surface,
	},
	iconButtonPrimary: { backgroundColor: colors.accentStrong },
	pressed: { opacity: 0.7 },
	loader: { marginTop: 40 },
	pinError: {
		color: colors.dangerSoft,
		fontSize: fontSizes.xs,
		paddingHorizontal: spacing.lg,
		paddingTop: spacing.sm,
	},
	list: { paddingVertical: 0, flexGrow: 1 },
	empty: { alignItems: "center", paddingVertical: 56, gap: spacing.sm },
	emptyIcon: {
		width: 56,
		height: 56,
		borderRadius: radii.lg,
		backgroundColor: colors.surfaceRaised,
		alignItems: "center",
		justifyContent: "center",
	},
	emptyTitle: { color: colors.text, fontSize: fontSizes.lg, fontWeight: "700" },
	emptyHint: {
		color: colors.mutedSoft,
		fontSize: fontSizes.sm,
		textAlign: "center",
		paddingHorizontal: spacing.lg,
	},
	row: {
		flexDirection: "row",
		alignItems: "center",
		paddingHorizontal: spacing.lg,
		paddingVertical: 11,
		gap: spacing.md,
		borderBottomWidth: 1,
		borderBottomColor: colors.borderSoft,
	},
	avatarWrap: { position: "relative", width: 48, height: 48 },
	onlineDot: {
		position: "absolute",
		right: 0,
		bottom: 0,
		width: 12,
		height: 12,
		borderRadius: 6,
		backgroundColor: colors.success,
		borderWidth: 2,
		borderColor: colors.bg,
	},
	rowPressed: { backgroundColor: colors.surface },
	rowBody: { flex: 1, gap: 3, minWidth: 0 },
	rowTop: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
	chatName: {
		color: colors.text,
		fontSize: fontSizes.md,
		fontWeight: "600",
		flex: 1,
	},
	time: { color: colors.mutedSoft, fontSize: fontSizes.xs },
	preview: { color: colors.muted, fontSize: fontSizes.sm, flex: 1 },
	previewIcon: { flexShrink: 0 },
	channelIcon: { flexShrink: 0 },
	pinMark: { fontSize: 12 },
	callBadge: {
		color: colors.success,
		fontSize: fontSizes.xs,
		fontWeight: "700",
	},
	mentionBadge: {
		backgroundColor: "#6d4aff",
		borderRadius: radii.pill,
		minWidth: 20,
		paddingHorizontal: 6,
		paddingVertical: 2,
		alignItems: "center",
	},
	badge: {
		backgroundColor: colors.accentStrong,
		borderRadius: radii.pill,
		minWidth: 20,
		paddingHorizontal: 6,
		paddingVertical: 2,
		alignItems: "center",
	},
	badgeText: { color: "#fff", fontSize: fontSizes.xs, fontWeight: "700" },
});

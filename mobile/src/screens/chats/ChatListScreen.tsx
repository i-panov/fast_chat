import { Ionicons } from "@expo/vector-icons";
import { toggleChatPin } from "@fastchat/shared/chat/pin";
import { scheduleSync } from "@fastchat/shared/sync/syncEngine";
import type { Chat } from "@fastchat/shared/types/api";
import { chatTitle, formatChatTime } from "@fastchat/shared/utils/chat";
import { useState } from "react";
import {
	ActivityIndicator,
	FlatList,
	Pressable,
	StyleSheet,
	Text,
	View,
} from "react-native";
import type { MobileCall } from "../../app/hooks/call/useMobileCall.ts";
import { useChatPreviews, useChats } from "../../app/hooks/useLiveData.ts";
import type { MobileSessionController } from "../../app/MobileSession.ts";
import { translate, useI18n } from "../../i18n/store.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { colors, fontSizes, radii, spacing } from "../../platform/theme.ts";
import { IncomingCallBanner } from "../call/IncomingCallBanner.tsx";
import { MobileAvatar } from "../common/MobileAvatar.tsx";
import { KeySetupModal } from "../settings/KeySetupModal.tsx";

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
	incomingCall?: MobileCall;
	onRestoreIncoming?: () => void;
}

function previewOf(
	chat: Chat,
	preview: { text?: string; kind?: string } | undefined,
): string {
	const last = chat.lastMessage;
	if (last === undefined) return translate("No messages yet");
	if (last.encrypted) {
		if (preview?.text !== undefined) return preview.text;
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
		case "text":
			return last.text ?? "";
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
	token,
	pinning,
	onOpen,
	onTogglePin,
}: {
	item: Chat;
	preview: { text?: string; kind?: string } | undefined;
	userId: string;
	token: string | undefined;
	pinning: boolean;
	onOpen: () => void;
	onTogglePin: () => void;
}) {
	const { t } = useI18n();
	const title = chatTitle(item, userId);
	const pinned = item.pinnedAt !== undefined && item.pinnedAt !== null;
	return (
		<Pressable
			style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
			accessibilityRole="button"
			accessibilityLabel={title}
			onPress={onOpen}
		>
			<MobileAvatar
				avatarUrl={
					item.type === "private"
						? item.members.find((member) => member.id !== userId)?.avatarUrl
						: item.avatarUrl
				}
				token={token}
				label={title}
				size={48}
			/>
			<View style={styles.rowBody}>
				<View style={styles.rowTop}>
					<Text style={styles.chatName} numberOfLines={1}>
						{title}
					</Text>
					<Text style={styles.time}>
						{formatChatTime(item.lastMessage?.createdAt ?? item.createdAt)}
					</Text>
				</View>
				<View style={styles.rowTop}>
					<Text style={styles.preview} numberOfLines={1}>
						{previewOf(item, preview)}
					</Text>
					{pinned ? <Text style={styles.pinMark}>📌</Text> : null}
					{(item.unreadCount ?? 0) > 0 ? (
						<View style={styles.badge}>
							<Text style={styles.badgeText}>{item.unreadCount}</Text>
						</View>
					) : null}
					<Pressable
						testID={`chat-pin-${item.id}`}
						style={styles.pinButton}
						disabled={pinning}
						hitSlop={8}
						accessibilityRole="button"
						accessibilityLabel={pinned ? t("Unpin") : t("Pin")}
						onPress={onTogglePin}
					>
						<Text
							style={[
								styles.pinButtonText,
								pinned ? styles.pinButtonTextActive : null,
							]}
						>
							{pinned ? "📌" : t("Pin")}
						</Text>
					</Pressable>
				</View>
			</View>
		</Pressable>
	);
}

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
	incomingCall,
	onRestoreIncoming,
}: ChatListScreenProps) {
	const { t } = useI18n();
	const { chats, loading } = useChats(platform, userId);
	const previews = useChatPreviews(platform, chats, userId);
	const token = session.getSnapshot().activeAccount?.token;
	const [pinningId, setPinningId] = useState<string | null>(null);
	const [pinError, setPinError] = useState<string | null>(null);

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

	const syncLabel =
		syncState === "syncing"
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
								syncState === "error"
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
					<HeaderAction
						icon="sync-outline"
						label={t("Sync")}
						onPress={() => {
							scheduleSync();
						}}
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
								{t("Tap Sync to refresh from the server.")}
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
							token={token}
							pinning={pinningId !== null}
							onOpen={() => onOpenChat(item)}
							onTogglePin={() => {
								void togglePin(item);
							}}
						/>
					)}
				/>
			)}
			<KeySetupModal activeToken={token ?? null} activeScope={userId} />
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
	list: { paddingVertical: 0 },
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
	pinMark: { fontSize: 12 },
	pinButton: {
		minWidth: 28,
		height: 28,
		paddingHorizontal: 4,
		borderRadius: radii.pill,
		alignItems: "center",
		justifyContent: "center",
	},
	pinButtonText: {
		color: colors.muted,
		fontSize: fontSizes.xs,
		fontWeight: "600",
	},
	pinButtonTextActive: { fontSize: 12 },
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

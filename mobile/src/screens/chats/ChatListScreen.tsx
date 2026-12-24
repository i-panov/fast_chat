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
	onLogout: () => void;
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
	danger = false,
}: {
	icon: React.ComponentProps<typeof Ionicons>["name"];
	label: string;
	onPress: () => void;
	primary?: boolean;
	danger?: boolean;
}) {
	return (
		<Pressable
			style={({ pressed }) => [
				styles.actionButton,
				primary ? styles.actionPrimary : null,
				danger ? styles.actionDanger : null,
				pressed && styles.pressed,
			]}
			accessibilityRole="button"
			accessibilityLabel={label}
			hitSlop={4}
			onPress={onPress}
		>
			<Ionicons
				name={icon}
				size={16}
				color={primary ? "#fff" : danger ? colors.dangerSoft : colors.text}
			/>
			<Text
				style={[
					styles.actionText,
					primary ? styles.actionTextPrimary : null,
					danger ? styles.actionTextDanger : null,
				]}
			>
				{label}
			</Text>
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
				size={46}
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
					{pinned ? (
						<Ionicons name="pin" size={13} color={colors.accent} />
					) : null}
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
						<Ionicons
							name={pinned ? "pin" : "pin-outline"}
							size={15}
							color={pinned ? colors.accent : colors.muted}
						/>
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
	onLogout,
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
					<Text style={styles.subtitle} numberOfLines={1}>
						{nick} · {syncLabel}
					</Text>
				</View>
				<Pressable
					style={styles.profileButton}
					accessibilityRole="button"
					accessibilityLabel={t("Profile")}
					onPress={onProfile}
				>
					<Ionicons
						name="person-circle-outline"
						size={24}
						color={colors.text}
					/>
				</Pressable>
			</View>
			<View style={styles.actionsRow}>
				<HeaderAction
					icon="add-circle-outline"
					label={t("New chat")}
					onPress={onNewChat}
					primary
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
				<HeaderAction
					icon="log-out-outline"
					label={t("Logout")}
					onPress={onLogout}
					danger
				/>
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
			<View style={styles.sessionRow}>
				<Text style={styles.sessionText}>
					{t("Accounts: {{count}}", {
						count: session.getSnapshot().accounts.length,
					})}
				</Text>
				<Text style={styles.sessionText} numberOfLines={1}>
					{t("user: {{id}}", { id: userId })}
				</Text>
			</View>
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
		paddingBottom: spacing.sm,
		gap: spacing.sm,
	},
	headerText: { flex: 1 },
	title: { color: colors.text, fontSize: fontSizes.title, fontWeight: "700" },
	subtitle: { color: colors.mutedSoft, fontSize: fontSizes.xs, marginTop: 2 },
	profileButton: {
		width: 44,
		height: 44,
		borderRadius: radii.pill,
		alignItems: "center",
		justifyContent: "center",
		backgroundColor: colors.surface,
	},
	actionsRow: {
		flexDirection: "row",
		flexWrap: "wrap",
		gap: spacing.sm,
		paddingHorizontal: spacing.lg,
		paddingBottom: spacing.md,
		borderBottomWidth: 1,
		borderBottomColor: colors.borderSoft,
	},
	actionButton: {
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		minHeight: 40,
		backgroundColor: colors.surface,
		borderRadius: radii.pill,
		paddingHorizontal: spacing.md,
	},
	actionPrimary: { backgroundColor: colors.accentStrong },
	actionDanger: { backgroundColor: "rgba(224,49,49,0.12)" },
	pressed: { opacity: 0.75 },
	actionText: { color: colors.text, fontSize: fontSizes.sm, fontWeight: "600" },
	actionTextPrimary: { color: "#fff" },
	actionTextDanger: { color: colors.dangerSoft },
	loader: { marginTop: 40 },
	pinError: {
		color: colors.dangerSoft,
		fontSize: fontSizes.xs,
		paddingHorizontal: spacing.lg,
		paddingTop: spacing.sm,
	},
	list: { padding: spacing.md, gap: spacing.sm },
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
		backgroundColor: colors.surface,
		borderRadius: radii.lg,
		borderWidth: 1,
		borderColor: colors.borderSoft,
		padding: spacing.md,
		gap: spacing.md,
	},
	rowPressed: {
		backgroundColor: colors.surfaceRaised,
		borderColor: colors.border,
	},
	rowBody: { flex: 1, gap: 4, minWidth: 0 },
	rowTop: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
	chatName: {
		color: colors.text,
		fontSize: fontSizes.md,
		fontWeight: "600",
		flex: 1,
	},
	time: { color: colors.mutedSoft, fontSize: fontSizes.xs },
	preview: { color: colors.muted, fontSize: fontSizes.sm, flex: 1 },
	pinButton: {
		width: 30,
		height: 30,
		borderRadius: radii.pill,
		alignItems: "center",
		justifyContent: "center",
	},
	badge: {
		backgroundColor: "#3b82f6",
		borderRadius: radii.pill,
		minWidth: 20,
		paddingHorizontal: 6,
		paddingVertical: 2,
		alignItems: "center",
	},
	badgeText: { color: "#fff", fontSize: fontSizes.xs, fontWeight: "700" },
	sessionRow: {
		padding: 10,
		borderTopWidth: 1,
		borderTopColor: colors.borderSoft,
		flexDirection: "row",
		justifyContent: "space-between",
		gap: spacing.sm,
	},
	sessionText: { color: "#6f7a8f", fontSize: fontSizes.xs, flexShrink: 1 },
});

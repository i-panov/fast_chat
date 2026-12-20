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

	return (
		<View style={styles.root}>
			{incomingCall !== undefined ? (
				<IncomingCallBanner call={incomingCall} onRestore={onRestoreIncoming} />
			) : null}
			<View style={styles.header}>
				<View style={styles.headerText}>
					<Text style={styles.title}>{t("Chats")}</Text>
					<Text style={styles.subtitle}>
						{nick} · {t(syncState === "syncing" ? "syncing…" : syncState)}
					</Text>
				</View>
				<Pressable style={styles.headerButton} onPress={onProfile}>
					<Text style={styles.headerButtonText}>{t("Profile")}</Text>
				</Pressable>
			</View>
			<View style={styles.actionsRow}>
				<Pressable style={styles.headerButton} onPress={onNewChat}>
					<Text style={styles.headerButtonText}>{t("New chat")}</Text>
				</Pressable>
				<Pressable style={styles.headerButton} onPress={onSearch}>
					<Text style={styles.headerButtonText}>{t("Search")}</Text>
				</Pressable>
				<Pressable
					style={styles.headerButton}
					onPress={() => {
						scheduleSync();
					}}
				>
					<Text style={styles.headerButtonText}>{t("Sync")}</Text>
				</Pressable>
				<Pressable style={styles.headerButton} onPress={onLogout}>
					<Text style={styles.headerButtonText}>{t("Logout")}</Text>
				</Pressable>
			</View>
			{pinError !== null ? (
				<Text style={styles.pinError}>{pinError}</Text>
			) : null}
			{loading ? (
				<ActivityIndicator style={styles.loader} color="#7aa2ff" />
			) : (
				<FlatList
					data={chats}
					keyExtractor={(chat) => chat.id}
					contentContainerStyle={styles.list}
					ListEmptyComponent={
						<View style={styles.empty}>
							<Text style={styles.emptyTitle}>{t("No chats yet")}</Text>
							<Text style={styles.emptyHint}>
								{t("Tap Sync to refresh from the server.")}
							</Text>
						</View>
					}
					renderItem={({ item }) => (
						<Pressable style={styles.row} onPress={() => onOpenChat(item)}>
							<MobileAvatar
								avatarUrl={
									item.type === "private"
										? item.members.find((m) => m.id !== userId)?.avatarUrl
										: item.avatarUrl
								}
								token={token}
								label={chatTitle(item, userId)}
								size={44}
							/>
							<View style={styles.rowBody}>
								<View style={styles.rowTop}>
									<Text style={styles.chatName} numberOfLines={1}>
										{chatTitle(item, userId)}
									</Text>
									<Pressable
										style={styles.pinButton}
										disabled={pinningId !== null}
										onPress={() => {
											void togglePin(item);
										}}
									>
										<Text style={styles.pinButtonText}>
											{item.pinnedAt ? "📌" : t("Pin")}
										</Text>
									</Pressable>
									<Text style={styles.time}>
										{formatChatTime(
											item.lastMessage?.createdAt ?? item.createdAt,
										)}
									</Text>
								</View>
								<View style={styles.rowTop}>
									<Text style={styles.preview} numberOfLines={1}>
										{previewOf(
											item,
											item.lastMessage === undefined
												? undefined
												: previews.get(item.lastMessage.id),
										)}
									</Text>
									{(item.unreadCount ?? 0) > 0 ? (
										<View style={styles.badge}>
											<Text style={styles.badgeText}>{item.unreadCount}</Text>
										</View>
									) : null}
								</View>
							</View>
						</Pressable>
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
				<Text style={styles.sessionText}>
					{t("user: {{id}}", { id: userId })}
				</Text>
			</View>
		</View>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: "#0f1115" },
	header: {
		flexDirection: "row",
		alignItems: "center",
		paddingHorizontal: 16,
		paddingTop: 12,
		paddingBottom: 12,
		gap: 8,
		borderBottomWidth: 1,
		borderBottomColor: "#222632",
	},
	headerText: { flex: 1 },
	title: { color: "#f4f6fb", fontSize: 24, fontWeight: "700" },
	subtitle: { color: "#8f98ab", fontSize: 12, marginTop: 2 },
	actionsRow: {
		flexDirection: "row",
		flexWrap: "wrap",
		gap: 8,
		paddingHorizontal: 16,
		paddingVertical: 10,
		borderBottomWidth: 1,
		borderBottomColor: "#222632",
	},
	headerButton: {
		backgroundColor: "#1f2430",
		borderRadius: 8,
		paddingHorizontal: 10,
		paddingVertical: 8,
	},
	headerButtonText: { color: "#cdd5e4", fontSize: 12, fontWeight: "600" },
	loader: { marginTop: 40 },
	pinError: {
		color: "#ff8a8a",
		fontSize: 12,
		paddingHorizontal: 16,
		paddingTop: 8,
	},
	pinButton: {
		backgroundColor: "#1f2430",
		borderRadius: 6,
		paddingHorizontal: 6,
		paddingVertical: 2,
	},
	pinButtonText: { color: "#b9c6de", fontSize: 10, fontWeight: "600" },
	list: { padding: 12, gap: 8 },
	empty: { alignItems: "center", paddingVertical: 60, gap: 6 },
	emptyTitle: { color: "#d6dce8", fontSize: 17, fontWeight: "600" },
	emptyHint: { color: "#8f98ab", fontSize: 13 },
	row: {
		flexDirection: "row",
		alignItems: "center",
		backgroundColor: "#1a1d24",
		borderRadius: 12,
		padding: 12,
		gap: 12,
	},
	avatar: {
		width: 44,
		height: 44,
		borderRadius: 22,
		backgroundColor: "#2b3445",
		alignItems: "center",
		justifyContent: "center",
	},
	avatarText: { color: "#dbe5ff", fontSize: 17, fontWeight: "700" },
	rowBody: { flex: 1, gap: 4 },
	rowTop: { flexDirection: "row", alignItems: "center", gap: 8 },
	chatName: { color: "#f4f6fb", fontSize: 16, fontWeight: "600", flex: 1 },
	time: { color: "#7f899c", fontSize: 11 },
	preview: { color: "#9aa5b8", fontSize: 13, flex: 1 },
	badge: {
		backgroundColor: "#3b82f6",
		borderRadius: 10,
		minWidth: 20,
		paddingHorizontal: 6,
		paddingVertical: 2,
		alignItems: "center",
	},
	badgeText: { color: "#fff", fontSize: 11, fontWeight: "700" },
	sessionRow: {
		padding: 10,
		borderTopWidth: 1,
		borderTopColor: "#222632",
		flexDirection: "row",
		justifyContent: "space-between",
	},
	sessionText: { color: "#6f7a8f", fontSize: 11 },
});

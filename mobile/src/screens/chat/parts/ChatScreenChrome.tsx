import { Ionicons } from "@expo/vector-icons";
import type { groupCallAvailability } from "@fastchat/shared/calls/groupCallAvailability";
import type { Chat } from "@fastchat/shared/types/api";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import type { MobileCall } from "../../../app/hooks/call/useMobileCall.ts";
import type { useMobileGroupCall } from "../../../app/hooks/call/useMobileGroupCall.ts";
import type { useMobileThreadOpener } from "../../../app/hooks/useMobileThreadOpener.ts";
import { useI18n } from "../../../i18n/store.ts";
import type { MobilePlatform } from "../../../platform/runtime.ts";
import { colors, fontSizes, radii, spacing } from "../../../platform/theme.ts";
import { GroupCallScreen } from "../../call/GroupCallScreen.tsx";
import { ChannelSettingsScreen } from "../../settings/ChannelSettingsScreen.tsx";
import { GroupSettingsScreen } from "../../settings/GroupSettingsScreen.tsx";
import { ThreadScreen } from "../ThreadScreen.tsx";

export function groupCallButtonLabel(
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

export function ChatHeaderBar({
	title,
	chat,
	call,
	callPeer,
	callBusy,
	groupAvailable,
	groupInCall,
	pinnedCount,
	onGroupCall,
	onOpenPins,
	onOpenInfo,
	onStartSelection,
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
	pinnedCount: number;
	onGroupCall: () => void;
	onOpenPins: () => void;
	onOpenInfo: () => void;
	onStartSelection?: () => void;
	onBack: () => void;
	onSettings: () => void;
	t: ReturnType<typeof useI18n>["t"];
}) {
	return (
		<View style={styles.header}>
			<Pressable
				style={styles.headerButton}
				hitSlop={6}
				accessibilityRole="button"
				accessibilityLabel={t("‹ Back")}
				onPress={onBack}
			>
				<Ionicons name="chevron-back" size={22} color={colors.accent} />
			</Pressable>
			<Pressable
				testID="chat-info-open"
				style={styles.titleButton}
				accessibilityRole="button"
				accessibilityLabel={t("chat.info")}
				onPress={onOpenInfo}
			>
				<Text style={styles.title} numberOfLines={1}>
					{title}
				</Text>
			</Pressable>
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
						color={callBusy || groupInCall ? colors.mutedSoft : colors.accent}
					/>
				</Pressable>
			) : null}
			{chat.type === "group" ? (
				<Pressable
					testID="group-call-start"
					style={styles.headerButton}
					disabled={callBusy}
					accessibilityLabel={groupCallButtonLabel(
						t,
						groupInCall,
						groupAvailable.available,
						groupAvailable.reason,
					)}
					onPress={() => {
						if (!groupInCall && !groupAvailable.available) {
							Alert.alert(
								t("call.join"),
								groupCallButtonLabel(
									t,
									groupInCall,
									groupAvailable.available,
									groupAvailable.reason,
								),
							);
							return;
						}
						onGroupCall();
					}}
				>
					<Ionicons
						name="call-outline"
						size={20}
						color={
							groupInCall
								? colors.success
								: callBusy || !groupAvailable.available
									? colors.mutedSoft
									: colors.accent
						}
					/>
				</Pressable>
			) : null}
			{onStartSelection !== undefined ? (
				<Pressable
					testID="selection-start"
					style={styles.headerButton}
					accessibilityLabel={t("message.select")}
					onPress={onStartSelection}
				>
					<Ionicons
						name="checkmark-circle-outline"
						size={20}
						color={colors.muted}
					/>
				</Pressable>
			) : null}
			<Pressable
				testID="pinned-open"
				style={styles.headerButton}
				accessibilityLabel={t("pins.open")}
				onPress={onOpenPins}
			>
				<Text
					style={[
						styles.pinnedEmoji,
						pinnedCount > 0 ? styles.pinnedEmojiActive : null,
					]}
				>
					📌{pinnedCount > 0 ? ` ${pinnedCount}` : ""}
				</Text>
			</Pressable>
			{chat.type === "group" || chat.type === "channel" ? (
				<Pressable
					style={styles.headerButton}
					accessibilityLabel={t("Settings")}
					onPress={onSettings}
				>
					<Ionicons name="settings-outline" size={20} color={colors.muted} />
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

export function ChatSelectionBar({
	count,
	onCancel,
	onDelete,
}: {
	count: number;
	onCancel: () => void;
	onDelete: () => void;
}) {
	const { t } = useI18n();
	return (
		<View style={styles.selectionBar}>
			<Pressable
				testID="selection-cancel"
				style={styles.selectionCancel}
				accessibilityLabel={t("message.cancelSelection")}
				onPress={onCancel}
			>
				<Ionicons name="close" size={20} color="#ced4da" />
			</Pressable>
			<Text style={styles.selectionCount}>
				{t("message.selectedCount", { count })}
			</Text>
			<Pressable
				testID="selection-delete"
				style={styles.selectionDelete}
				disabled={count === 0}
				accessibilityLabel={t("message.deleteSelected")}
				onPress={onDelete}
			>
				<Text style={styles.selectionDeleteText}>
					{t("message.deleteSelected")}
				</Text>
			</Pressable>
		</View>
	);
}

export function renderChatSubscreen(props: {
	groupCall: ReturnType<typeof useMobileGroupCall>;
	groupCallMinimized: boolean;
	onMinimizeGroupCall: () => void;
	title: string;
	settingsOpen: boolean;
	chat: Chat;
	platform: MobilePlatform;
	token: string;
	userId: string;
	userNick: string;
	activeThread: ReturnType<typeof useMobileThreadOpener>["activeThread"];
	onCloseSettings: () => void;
	onRemoved: () => void;
	onChatUpdated?: (chat: Chat) => void;
	onCloseThread: () => void;
}) {
	if (props.groupCall.phase === "active" && !props.groupCallMinimized) {
		return (
			<GroupCallScreen
				groupCall={props.groupCall}
				title={props.title}
				onMinimize={props.onMinimizeGroupCall}
			/>
		);
	}
	if (
		props.settingsOpen &&
		(props.chat.type === "group" || props.chat.type === "channel")
	) {
		return (
			<ChatSettingsSubscreen
				chat={props.chat}
				platform={props.platform}
				token={props.token}
				userId={props.userId}
				onBack={props.onCloseSettings}
				onRemoved={props.onRemoved}
				onChatUpdated={props.onChatUpdated}
			/>
		);
	}
	if (props.activeThread !== null) {
		return (
			<ThreadScreen
				platform={props.platform}
				chatId={props.chat.id}
				threadId={props.activeThread.id}
				parent={props.activeThread.parent}
				token={props.token}
				userId={props.userId}
				userNick={props.userNick}
				onBack={props.onCloseThread}
			/>
		);
	}
	return null;
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: colors.bg },
	header: {
		flexDirection: "row",
		alignItems: "center",
		paddingHorizontal: spacing.sm,
		paddingVertical: spacing.sm,
		borderBottomWidth: 1,
		borderBottomColor: colors.borderSoft,
		gap: 4,
	},
	headerButton: {
		minWidth: 38,
		height: 38,
		borderRadius: radii.pill,
		alignItems: "center",
		justifyContent: "center",
		flexDirection: "row",
		gap: 2,
		paddingHorizontal: 6,
	},
	titleButton: { flex: 1, minWidth: 0 },
	title: {
		color: colors.text,
		fontSize: fontSizes.lg,
		fontWeight: "700",
		flex: 1,
		marginLeft: 2,
	},
	pinnedEmoji: { fontSize: 14, opacity: 0.75 },
	pinnedEmojiActive: { opacity: 1 },
	selectionBar: {
		flexDirection: "row",
		alignItems: "center",
		gap: 10,
		paddingHorizontal: spacing.md,
		paddingVertical: 10,
		backgroundColor: colors.surface,
		borderBottomWidth: 1,
		borderBottomColor: colors.borderSoft,
	},
	selectionCancel: { padding: 4 },
	selectionCount: {
		color: colors.textStrong,
		fontSize: fontSizes.sm,
		fontWeight: "600",
		flex: 1,
	},
	selectionDelete: {
		backgroundColor: colors.danger,
		borderRadius: radii.sm,
		paddingHorizontal: 10,
		paddingVertical: 6,
	},
	selectionDeleteText: { color: "#fff", fontSize: 12, fontWeight: "600" },
});

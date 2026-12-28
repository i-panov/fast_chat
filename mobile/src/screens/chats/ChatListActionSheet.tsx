import { Ionicons } from "@expo/vector-icons";
import type { Chat } from "@fastchat/shared/types/api";
import { chatTitle } from "@fastchat/shared/utils/chat";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "../../i18n/store.ts";
import {
	colors,
	fontSizes,
	radii,
	spacing,
	useReducedMotion,
} from "../../platform/theme.ts";

interface ChatListActionSheetProps {
	chat: Chat | null;
	userId: string;
	pinned: boolean;
	pinning?: boolean;
	canDelete?: boolean;
	onPin: () => void;
	onDelete?: () => void;
	onClose: () => void;
}

// Long-press chat menu: pin/unpin and, when the user is allowed to remove the
// chat, delete it.
export function ChatListActionSheet({
	chat,
	userId,
	pinned,
	pinning = false,
	canDelete = false,
	onPin,
	onDelete,
	onClose,
}: ChatListActionSheetProps) {
	const { t } = useI18n();
	const reducedMotion = useReducedMotion();
	if (chat === null) return null;
	const title = chatTitle(chat, userId);
	const label = pinned ? t("Unpin") : t("Pin");
	return (
		<Modal
			testID="chat-list-action-sheet-modal"
			visible
			transparent
			animationType={reducedMotion ? "none" : "fade"}
			onRequestClose={onClose}
			statusBarTranslucent
		>
			<View style={styles.overlay}>
				<Pressable
					style={styles.backdrop}
					accessibilityRole="button"
					accessibilityLabel={t("Close")}
					onPress={onClose}
				/>
				<View
					testID="chat-list-action-sheet"
					style={styles.sheet}
					accessibilityViewIsModal
				>
					<View style={styles.grabber} />
					<View style={styles.header}>
						<Text style={styles.title} numberOfLines={1}>
							{title}
						</Text>
						<Pressable
							testID="chat-list-action-close"
							style={styles.closeButton}
							hitSlop={8}
							accessibilityRole="button"
							accessibilityLabel={t("Close")}
							onPress={onClose}
						>
							<Ionicons name="close" size={18} color={colors.muted} />
						</Pressable>
					</View>
					<View style={styles.actions}>
						<Pressable
							testID="chat-list-action-pin"
							style={({ pressed }) => [
								styles.actionRow,
								pinning ? styles.actionDisabled : null,
								pressed && styles.actionPressed,
							]}
							disabled={pinning}
							accessibilityRole="button"
							accessibilityLabel={label}
							onPress={onPin}
						>
							<View style={styles.actionIcon}>
								<Text style={styles.actionEmoji}>📌</Text>
							</View>
							<Text style={styles.actionLabel}>{label}</Text>
						</Pressable>
						{canDelete && onDelete !== undefined ? (
							<Pressable
								testID="chat-list-action-delete"
								style={({ pressed }) => [
									styles.actionRow,
									pressed && styles.actionPressed,
								]}
								accessibilityRole="button"
								accessibilityLabel={t("chat.deleteChat")}
								onPress={onDelete}
							>
								<View style={styles.actionIcon}>
									<Text style={styles.actionEmoji}>🗑️</Text>
								</View>
								<Text style={[styles.actionLabel, styles.dangerText]}>
									{t("chat.deleteChat")}
								</Text>
							</Pressable>
						) : null}
					</View>
				</View>
			</View>
		</Modal>
	);
}

const styles = StyleSheet.create({
	overlay: {
		flex: 1,
		justifyContent: "flex-end",
		backgroundColor: colors.overlay,
	},
	backdrop: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
	sheet: {
		backgroundColor: colors.surface,
		borderTopLeftRadius: radii.sheet,
		borderTopRightRadius: radii.sheet,
		borderTopWidth: 1,
		borderColor: colors.border,
		paddingTop: spacing.sm,
		paddingBottom: spacing.xl,
		paddingHorizontal: spacing.md,
		gap: spacing.sm,
	},
	grabber: {
		alignSelf: "center",
		width: 38,
		height: 4,
		borderRadius: radii.pill,
		backgroundColor: colors.border,
	},
	header: {
		flexDirection: "row",
		alignItems: "center",
		gap: spacing.sm,
		minHeight: 36,
	},
	title: {
		color: colors.text,
		fontSize: fontSizes.md,
		fontWeight: "700",
		flex: 1,
	},
	closeButton: {
		width: 32,
		height: 32,
		borderRadius: radii.pill,
		alignItems: "center",
		justifyContent: "center",
		backgroundColor: colors.surfaceRaised,
	},
	actions: { gap: 2 },
	actionRow: {
		flexDirection: "row",
		alignItems: "center",
		gap: spacing.sm,
		minHeight: 48,
		paddingHorizontal: spacing.sm,
		borderRadius: radii.md,
	},
	actionPressed: { backgroundColor: colors.surfaceRaised },
	actionDisabled: { opacity: 0.5 },
	actionIcon: {
		width: 32,
		height: 32,
		borderRadius: radii.pill,
		backgroundColor: colors.surfaceRaised,
		alignItems: "center",
		justifyContent: "center",
	},
	actionEmoji: { fontSize: 16 },
	actionLabel: {
		color: colors.text,
		fontSize: fontSizes.sm,
		fontWeight: "500",
	},
	dangerText: { color: colors.dangerSoft },
});

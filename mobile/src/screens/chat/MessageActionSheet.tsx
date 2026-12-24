import { Ionicons } from "@expo/vector-icons";
import type { ComponentProps } from "react";
import {
	Modal,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	View,
} from "react-native";
import type { ChatMessage } from "../../app/hooks/useLiveData.ts";
import { useI18n } from "../../i18n/store.ts";
import {
	colors,
	fontSizes,
	radii,
	spacing,
	useReducedMotion,
} from "../../platform/theme.ts";

export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🎉"] as const;

type IconName = ComponentProps<typeof Ionicons>["name"];

interface MessageActionSheetProps {
	message: ChatMessage | null;
	own: boolean;
	pinned: boolean;
	canPin?: boolean;
	canCreateThread?: boolean;
	canCopy?: boolean;
	canBlock?: boolean;
	canSelect?: boolean;
	onCopy?: () => void;
	onBlock?: () => void;
	onSelect?: () => void;
	onReply: () => void;
	onCreateThread?: () => void;
	onEdit: () => void;
	onDelete: () => void;
	onPin: () => void;
	onForward: () => void;
	onRetry: () => void;
	onCancel: () => void;
	onReact: (emoji: string) => void;
	onClose: () => void;
}

interface ActionItem {
	key: string;
	label: string;
	icon: IconName;
	onPress: () => void;
	danger?: boolean;
}

function makeActions(
	props: MessageActionSheetProps,
	t: ReturnType<typeof useI18n>["t"],
): ActionItem[] {
	const actions: ActionItem[] = [];
	if (props.canCopy && props.onCopy !== undefined) {
		actions.push({
			key: "copy",
			label: t("message.copy"),
			icon: "copy-outline",
			onPress: props.onCopy,
		});
	}
	actions.push({
		key: "reply",
		label: t("Reply"),
		icon: "arrow-undo-outline",
		onPress: props.onReply,
	});
	if (props.canCreateThread && props.onCreateThread !== undefined) {
		actions.push({
			key: "thread",
			label: t("message.createThread"),
			icon: "git-branch-outline",
			onPress: props.onCreateThread,
		});
	}
	if (props.own) {
		actions.push({
			key: "edit",
			label: t("Edit"),
			icon: "create-outline",
			onPress: props.onEdit,
		});
	}
	if (props.canPin) {
		actions.push({
			key: "pin",
			label: props.pinned ? t("Unpin") : t("Pin"),
			icon: props.pinned ? "pin" : "pin-outline",
			onPress: props.onPin,
		});
	}
	actions.push({
		key: "forward",
		label: t("Forward"),
		icon: "arrow-redo-outline",
		onPress: props.onForward,
	});
	if (props.message?.status === "failed") {
		actions.push({
			key: "retry",
			label: t("Retry"),
			icon: "refresh-outline",
			onPress: props.onRetry,
		});
	}
	if (
		props.message?.status === "queued" ||
		props.message?.status === "failed"
	) {
		actions.push({
			key: "cancel",
			label: t("Cancel"),
			icon: "close-circle-outline",
			onPress: props.onCancel,
		});
	}
	if (props.canSelect && props.onSelect !== undefined) {
		actions.push({
			key: "select",
			label: t("message.select"),
			icon: "checkmark-circle-outline",
			onPress: props.onSelect,
		});
	}
	if (props.canBlock && props.onBlock !== undefined) {
		actions.push({
			key: "block",
			label: t("message.block"),
			icon: "ban-outline",
			onPress: props.onBlock,
			danger: true,
		});
	}
	if (props.own) {
		actions.push({
			key: "delete",
			label: t("Delete"),
			icon: "trash-outline",
			onPress: props.onDelete,
			danger: true,
		});
	}
	return actions;
}

function ActionRow({ item }: { item: ActionItem }) {
	return (
		<Pressable
			testID={`message-action-${item.key}`}
			style={({ pressed }) => [
				styles.actionRow,
				item.danger === true ? styles.actionDanger : null,
				pressed && styles.actionPressed,
			]}
			accessibilityRole="button"
			accessibilityLabel={item.label}
			onPress={item.onPress}
		>
			<View
				style={[
					styles.actionIcon,
					item.danger === true ? styles.actionIconDanger : null,
				]}
			>
				<Ionicons
					name={item.icon}
					size={18}
					color={item.danger === true ? colors.dangerSoft : colors.text}
				/>
			</View>
			<Text
				style={[
					styles.actionLabel,
					item.danger === true ? styles.actionLabelDanger : null,
				]}
			>
				{item.label}
			</Text>
		</Pressable>
	);
}

export function MessageActionSheet(props: MessageActionSheetProps) {
	const { t } = useI18n();
	const reducedMotion = useReducedMotion();
	if (props.message === null) return null;

	const actions = makeActions(props, t);
	const primary = actions.filter((item) => item.danger !== true);
	const danger = actions.filter((item) => item.danger === true);

	return (
		<Modal
			testID="message-action-sheet-modal"
			visible
			transparent
			animationType={reducedMotion ? "none" : "fade"}
			onRequestClose={props.onClose}
			statusBarTranslucent
		>
			<View style={styles.overlay}>
				<Pressable
					style={styles.backdrop}
					accessibilityRole="button"
					accessibilityLabel={t("Close")}
					onPress={props.onClose}
				/>
				<View
					testID="message-action-sheet"
					style={styles.sheet}
					accessibilityViewIsModal
				>
					<View style={styles.grabber} />
					{props.message.text !== "" ? (
						<View style={styles.previewCard}>
							<Text style={styles.previewAuthor} numberOfLines={1}>
								{props.message.fromNick}
							</Text>
							<Text style={styles.previewText} numberOfLines={2}>
								{props.message.text}
							</Text>
						</View>
					) : null}
					<Text style={styles.sectionLabel}>{t("reaction.add")}</Text>
					<ScrollView
						horizontal
						showsHorizontalScrollIndicator={false}
						contentContainerStyle={styles.emojiRow}
					>
						{QUICK_REACTIONS.map((emoji) => (
							<Pressable
								key={emoji}
								style={({ pressed }) => [
									styles.emojiButton,
									pressed && styles.actionPressed,
								]}
								accessibilityRole="button"
								accessibilityLabel={emoji}
								onPress={() => props.onReact(emoji)}
							>
								<Text style={styles.emojiText}>{emoji}</Text>
							</Pressable>
						))}
					</ScrollView>
					<ScrollView
						style={styles.actionsScroll}
						contentContainerStyle={styles.actionsList}
						showsVerticalScrollIndicator={false}
					>
						{primary.map((item) => (
							<ActionRow key={item.key} item={item} />
						))}
						{danger.length > 0 ? (
							<View style={styles.dangerGroup}>
								<View style={styles.divider} />
								{danger.map((item) => (
									<ActionRow key={item.key} item={item} />
								))}
							</View>
						) : null}
					</ScrollView>
					<Pressable
						testID="message-action-close"
						style={styles.closeButton}
						accessibilityRole="button"
						accessibilityLabel={t("Close")}
						onPress={props.onClose}
					>
						<Text style={styles.closeText}>{t("Close")}</Text>
					</Pressable>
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
		maxHeight: "78%",
		backgroundColor: colors.surface,
		borderTopLeftRadius: radii.sheet,
		borderTopRightRadius: radii.sheet,
		borderTopWidth: 1,
		borderColor: colors.border,
		paddingTop: spacing.sm,
		paddingBottom: spacing.lg,
		paddingHorizontal: spacing.md,
		gap: spacing.sm,
	},
	grabber: {
		alignSelf: "center",
		width: 38,
		height: 4,
		borderRadius: radii.pill,
		backgroundColor: colors.border,
		marginBottom: spacing.xs,
	},
	previewCard: {
		backgroundColor: colors.surfaceRaised,
		borderRadius: radii.md,
		paddingHorizontal: spacing.md,
		paddingVertical: spacing.sm,
		gap: 2,
	},
	previewAuthor: {
		color: colors.accent,
		fontSize: fontSizes.xs,
		fontWeight: "700",
	},
	previewText: { color: colors.text, fontSize: fontSizes.sm },
	sectionLabel: {
		color: colors.muted,
		fontSize: fontSizes.xs,
		fontWeight: "700",
		textTransform: "uppercase",
		letterSpacing: 0.4,
		paddingHorizontal: 2,
	},
	emojiRow: { gap: spacing.sm, paddingBottom: spacing.xs },
	emojiButton: {
		width: 44,
		height: 44,
		borderRadius: radii.pill,
		backgroundColor: colors.surfaceRaised,
		alignItems: "center",
		justifyContent: "center",
	},
	emojiText: { fontSize: 22 },
	actionsScroll: { maxHeight: 320 },
	actionsList: { gap: 2 },
	actionRow: {
		flexDirection: "row",
		alignItems: "center",
		gap: spacing.sm,
		minHeight: 48,
		paddingHorizontal: spacing.sm,
		borderRadius: radii.md,
	},
	actionPressed: { backgroundColor: colors.surfaceRaised },
	actionDanger: { backgroundColor: "rgba(224,49,49,0.10)" },
	actionIcon: {
		width: 32,
		height: 32,
		borderRadius: radii.pill,
		backgroundColor: colors.surfaceRaised,
		alignItems: "center",
		justifyContent: "center",
	},
	actionIconDanger: { backgroundColor: "rgba(224,49,49,0.18)" },
	actionLabel: {
		color: colors.text,
		fontSize: fontSizes.md,
		fontWeight: "500",
	},
	actionLabelDanger: { color: colors.dangerSoft },
	dangerGroup: { gap: 2 },
	divider: { height: 1, backgroundColor: colors.borderSoft, marginVertical: 6 },
	closeButton: {
		alignItems: "center",
		justifyContent: "center",
		minHeight: 44,
		borderRadius: radii.md,
		backgroundColor: colors.surfaceRaised,
	},
	closeText: { color: colors.muted, fontSize: fontSizes.sm, fontWeight: "700" },
});

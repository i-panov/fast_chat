import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { ChatMessage } from "../../app/hooks/useLiveData.ts";
import { useI18n } from "../../i18n/store.ts";

export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🎉"] as const;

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

function ActionButton({
	label,
	onPress,
}: {
	label: string;
	onPress: () => void;
}) {
	return (
		<Pressable style={styles.button} onPress={onPress}>
			<Text style={styles.buttonText}>{label}</Text>
		</Pressable>
	);
}

export function MessageActionSheet({
	message,
	own,
	pinned,
	canPin = true,
	canCreateThread = false,
	canCopy = false,
	canBlock = false,
	canSelect = false,
	onCopy,
	onBlock,
	onSelect,
	onReply,
	onCreateThread,
	onEdit,
	onDelete,
	onPin,
	onForward,
	onRetry,
	onCancel,
	onReact,
	onClose,
}: MessageActionSheetProps) {
	const { t } = useI18n();
	if (message === null) return null;
	return (
		<View style={styles.root}>
			<ScrollView horizontal showsHorizontalScrollIndicator={false}>
				<View style={styles.row}>
					{canCopy && onCopy !== undefined ? (
						<ActionButton label={t("message.copy")} onPress={onCopy} />
					) : null}
					<ActionButton label={t("Reply")} onPress={onReply} />
					{canCreateThread && onCreateThread !== undefined ? (
						<ActionButton
							label={t("message.createThread")}
							onPress={onCreateThread}
						/>
					) : null}
					{own ? <ActionButton label={t("Edit")} onPress={onEdit} /> : null}
					{canPin ? (
						<ActionButton
							label={pinned ? t("Unpin") : t("Pin")}
							onPress={onPin}
						/>
					) : null}
					<ActionButton label={t("Forward")} onPress={onForward} />
					{message.status === "failed" ? (
						<ActionButton label={t("Retry")} onPress={onRetry} />
					) : null}
					{message.status === "queued" || message.status === "failed" ? (
						<ActionButton label={t("Cancel")} onPress={onCancel} />
					) : null}
					{own ? <ActionButton label={t("Delete")} onPress={onDelete} /> : null}
					{canBlock && onBlock !== undefined ? (
						<ActionButton label={t("message.block")} onPress={onBlock} />
					) : null}
					{canSelect && onSelect !== undefined ? (
						<ActionButton label={t("message.select")} onPress={onSelect} />
					) : null}
					<ActionButton label={t("Close")} onPress={onClose} />
				</View>
			</ScrollView>
			<ScrollView horizontal showsHorizontalScrollIndicator={false}>
				<View style={styles.emojiRow}>
					{QUICK_REACTIONS.map((emoji) => (
						<Pressable
							key={emoji}
							style={styles.emojiButton}
							onPress={() => onReact(emoji)}
						>
							<Text style={styles.emojiText}>{emoji}</Text>
						</Pressable>
					))}
				</View>
			</ScrollView>
		</View>
	);
}

const styles = StyleSheet.create({
	root: {
		backgroundColor: "#141821",
		borderTopWidth: 1,
		borderTopColor: "#222632",
		paddingVertical: 6,
		gap: 4,
	},
	row: { flexDirection: "row", gap: 6, paddingHorizontal: 10 },
	emojiRow: { flexDirection: "row", gap: 6, paddingHorizontal: 10 },
	button: {
		backgroundColor: "#1f2430",
		borderRadius: 8,
		paddingHorizontal: 10,
		paddingVertical: 6,
	},
	buttonText: { color: "#cdd5e4", fontSize: 12, fontWeight: "600" },
	emojiButton: {
		backgroundColor: "#1f2430",
		borderRadius: 8,
		paddingHorizontal: 9,
		paddingVertical: 4,
	},
	emojiText: { fontSize: 16 },
});

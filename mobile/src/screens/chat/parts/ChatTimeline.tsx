import { Ionicons } from "@expo/vector-icons";
import { formatDateLabel } from "@fastchat/shared/utils/chat";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, radii, spacing } from "../../../platform/theme.ts";

export interface TimelineMessage {
	id: string;
	createdAt: string;
}

export type ChatTimelineItem<T extends TimelineMessage> =
	| { kind: "separator"; key: string; label: string }
	| { kind: "message"; key: string; message: T };

// buildDatedTimeline inserts one date separator before the first message of
// each day (like the web MessageList) and reverses the result for the inverted
// FlatList, where index 0 is the newest message at the bottom.
export function buildDatedTimeline<T extends TimelineMessage>(
	messages: readonly T[],
	locale: string,
	labelFor: (isoStr: string, locale?: string) => string = formatDateLabel,
): ChatTimelineItem<T>[] {
	const dateFormat: Intl.DateTimeFormatOptions = {
		day: "2-digit",
		month: "2-digit",
		year: "numeric",
	};
	const result: ChatTimelineItem<T>[] = [];
	let lastDateKey = "";
	for (const message of messages) {
		const parsed = new Date(message.createdAt);
		const dateKey = Number.isNaN(parsed.getTime())
			? message.createdAt
			: parsed.toLocaleDateString(locale, dateFormat);
		if (dateKey !== lastDateKey) {
			result.push({
				kind: "separator",
				key: "sep-" + dateKey,
				label: labelFor(message.createdAt, locale),
			});
			lastDateKey = dateKey;
		}
		result.push({ kind: "message", key: message.id, message });
	}
	return result.reverse();
}

export function ChatDateSeparator({ label }: { label: string }) {
	return (
		<View style={styles.separatorRow} testID="chat-date-separator">
			<Text style={styles.separatorText}>{label}</Text>
		</View>
	);
}

export const SCROLL_TO_LATEST_THRESHOLD = 80;

export function ScrollToLatestButton({
	visible,
	onPress,
	label,
}: {
	visible: boolean;
	onPress: () => void;
	label: string;
}) {
	if (!visible) return null;
	return (
		<Pressable
			testID="chat-scroll-to-latest"
			accessibilityRole="button"
			accessibilityLabel={label}
			style={styles.scrollButton}
			onPress={onPress}
		>
			<Ionicons name="arrow-down" size={20} color={colors.text} />
		</Pressable>
	);
}

const styles = StyleSheet.create({
	separatorRow: {
		alignItems: "center",
		justifyContent: "center",
		paddingVertical: spacing.xs,
	},
	separatorText: {
		color: colors.muted,
		backgroundColor: colors.surfaceRaised,
		borderRadius: radii.pill,
		paddingHorizontal: 10,
		paddingVertical: 4,
		fontSize: 11,
		fontWeight: "600",
		overflow: "hidden",
	},
	scrollButton: {
		position: "absolute",
		right: spacing.md,
		bottom: spacing.md,
		width: 42,
		height: 42,
		borderRadius: 21,
		alignItems: "center",
		justifyContent: "center",
		backgroundColor: colors.surfaceRaised,
		borderWidth: 1,
		borderColor: colors.border,
		zIndex: 2,
		elevation: 4,
	},
});

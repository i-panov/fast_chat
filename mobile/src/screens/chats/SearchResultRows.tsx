import type { MessageSearchResult } from "@fastchat/shared/search/localMessages";
import type { ChannelSearchResult } from "@fastchat/shared/types/api";
import { formatTime } from "@fastchat/shared/utils/chat";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "../../i18n/store.ts";

export function MessageResultRow({
	item,
	onPress,
}: {
	item: MessageSearchResult;
	onPress: () => void;
}) {
	return (
		<Pressable style={styles.row} onPress={onPress}>
			<View style={styles.rowTop}>
				<Text style={styles.title} numberOfLines={1}>
					{item.chatTitle}
				</Text>
				<Text style={styles.time}>{formatTime(item.message.createdAt)}</Text>
			</View>
			<Text style={styles.preview} numberOfLines={2}>
				{item.message.text}
			</Text>
		</Pressable>
	);
}

export function ChannelResultRow({
	item,
	busy,
	onPress,
}: {
	item: ChannelSearchResult;
	busy: boolean;
	onPress: () => void;
}) {
	const { t } = useI18n();
	return (
		<Pressable style={styles.row} disabled={busy} onPress={onPress}>
			<View style={styles.rowTop}>
				<Text style={styles.title} numberOfLines={1}>
					{item.name}
				</Text>
				<Text style={styles.time}>
					{item.subscribed ? t("Open") : t("Subscribe")}
				</Text>
			</View>
			<Text style={styles.preview} numberOfLines={2}>
				@{item.username}
				{item.domain !== undefined ? `@${item.domain}` : ""} ·{" "}
				{item.memberCount} members
				{item.federated ? " · federated" : ""}
			</Text>
			{item.description !== undefined && item.description !== "" ? (
				<Text style={styles.preview} numberOfLines={2}>
					{item.description}
				</Text>
			) : null}
		</Pressable>
	);
}

const styles = StyleSheet.create({
	row: {
		backgroundColor: "#1a1d24",
		borderRadius: 12,
		padding: 12,
		gap: 4,
	},
	rowTop: { flexDirection: "row", alignItems: "center", gap: 8 },
	title: { color: "#f4f6fb", fontSize: 15, fontWeight: "600", flex: 1 },
	time: { color: "#7f899c", fontSize: 11 },
	preview: { color: "#a9b4c8", fontSize: 13 },
});

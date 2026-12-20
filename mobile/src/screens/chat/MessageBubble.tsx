import { formatTime } from "@fastchat/shared/utils/chat";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import type { ChatMessage } from "../../app/hooks/useLiveData.ts";
import { useI18n } from "../../i18n/store.ts";
import { MobileAvatar } from "../common/MobileAvatar.tsx";
import { InlineKeyboard } from "./InlineKeyboard.tsx";
import { MessageAttachment } from "./MessageAttachment.tsx";
import { OsmMiniMap } from "./OsmMap.tsx";

interface MessageBubbleProps {
	item: ChatMessage;
	own: boolean;
	token: string;
	chatId: string;
	userId: string;
	selected: boolean;
	pinned: boolean;
	authorAvatarUrl?: string;
	onPress: () => void;
	onToggleReaction: (emoji: string) => void;
	onOpenThread?: () => void;
}

export function MessageBubble({
	item,
	own,
	token,
	chatId,
	userId,
	selected,
	pinned,
	authorAvatarUrl,
	onPress,
	onToggleReaction,
	onOpenThread,
}: MessageBubbleProps) {
	const { t } = useI18n();
	return (
		<View style={[styles.row, own ? styles.rowOwn : styles.rowOther]}>
			{!own && authorAvatarUrl !== undefined ? (
				<MobileAvatar
					avatarUrl={authorAvatarUrl}
					token={token}
					label={item.fromNick}
					size={28}
				/>
			) : null}
			<Pressable
				style={[
					styles.bubble,
					own ? styles.bubbleOwn : styles.bubbleOther,
					selected ? styles.selected : null,
				]}
				onPress={onPress}
			>
				{!own ? <Text style={styles.author}>{item.fromNick}</Text> : null}
				{item.replyTo !== undefined ? (
					<View style={styles.reply}>
						<Text style={styles.replyAuthor} numberOfLines={1}>
							↪ {item.replyTo.fromNick}
						</Text>
						<Text style={styles.replyText} numberOfLines={2}>
							{item.replyTo.text}
						</Text>
					</View>
				) : null}
				<Text style={styles.messageText}>
					{item.undecryptable === true ? t("[encrypted message]") : item.text}
				</Text>
				{item.editedAt !== undefined ? (
					<Text style={styles.edited}>{t("(edited)")}</Text>
				) : null}
				{item.files?.map((file) => (
					<MessageAttachment
						key={file.id}
						token={token}
						userId={userId}
						message={item}
						file={file}
					/>
				))}
				{item.location !== undefined ? (
					<Pressable
						onPress={() => {
							void Linking.openURL(
								`https://www.openstreetmap.org/?mlat=${item.location?.lat}&mlon=${item.location?.lng}#map=14/${item.location?.lat}/${item.location?.lng}`,
							);
						}}
					>
						<OsmMiniMap location={item.location} />
						<Text style={styles.attachment}>
							{t("Location: {{lat}}, {{lng}}", {
								lat: item.location.lat.toFixed(5),
								lng: item.location.lng.toFixed(5),
							})}
						</Text>
					</Pressable>
				) : null}
				{item.reactions !== undefined && item.reactions.length > 0 ? (
					<View style={styles.reactions}>
						{item.reactions.map((reaction) => (
							<Pressable
								key={reaction.emoji}
								style={[
									styles.reactionChip,
									reaction.me === true ? styles.reactionMine : null,
								]}
								onPress={() => onToggleReaction(reaction.emoji)}
							>
								<Text style={styles.reactionText}>
									{reaction.emoji} {reaction.count}
								</Text>
							</Pressable>
						))}
					</View>
				) : null}
				{item.replyMarkup !== undefined ? (
					<InlineKeyboard
						token={token}
						chatId={chatId}
						messageId={item.id}
						markup={item.replyMarkup}
					/>
				) : null}
				{pinned ? <Text style={styles.pinned}>📌 {t("Pinned")}</Text> : null}
				{onOpenThread !== undefined ? (
					<Pressable onPress={onOpenThread}>
						<Text style={styles.threadLink}>{t("Open thread")}</Text>
					</Pressable>
				) : null}
				<View style={styles.footer}>
					{item.viewCount !== undefined && item.viewCount > 0 ? (
						<Text style={styles.time}>👁 {item.viewCount}</Text>
					) : null}
					<Text style={styles.time}>{formatTime(item.createdAt)}</Text>
					<Text style={styles.status}>
						{item.status === "sent"
							? own
								? item.deliveryStatus === "read"
									? "✓✓"
									: item.deliveryStatus === "delivered"
										? "✓"
										: ""
								: ""
							: item.status}
					</Text>
				</View>
			</Pressable>
		</View>
	);
}

const styles = StyleSheet.create({
	bubble: {
		maxWidth: "82%",
		borderRadius: 14,
		paddingHorizontal: 12,
		paddingVertical: 8,
		gap: 2,
		borderWidth: 1,
		borderColor: "transparent",
	},
	row: {
		flexDirection: "row",
		alignItems: "flex-end",
		gap: 6,
		maxWidth: "100%",
	},
	rowOwn: { justifyContent: "flex-end" },
	rowOther: { justifyContent: "flex-start" },
	bubbleOwn: { backgroundColor: "#2b4f8b" },
	bubbleOther: { backgroundColor: "#1a1d24" },
	selected: { borderColor: "#7aa2ff" },
	author: { color: "#9fc0ff", fontSize: 12, fontWeight: "600" },
	reply: {
		borderLeftWidth: 2,
		borderLeftColor: "#7aa2ff",
		paddingLeft: 6,
		marginBottom: 3,
	},
	replyAuthor: { color: "#9fc0ff", fontSize: 11, fontWeight: "600" },
	replyText: { color: "#b9c6de", fontSize: 12 },
	messageText: { color: "#f4f6fb", fontSize: 15 },
	edited: { color: "#9aa5b8", fontSize: 10 },
	attachment: { color: "#b9c6de", fontSize: 12, marginTop: 2 },
	reactions: { flexDirection: "row", flexWrap: "wrap", gap: 4, marginTop: 4 },
	reactionChip: {
		backgroundColor: "#1f2430",
		borderRadius: 12,
		paddingHorizontal: 7,
		paddingVertical: 3,
	},
	reactionMine: { backgroundColor: "#355c9e" },
	reactionText: { color: "#e7edfa", fontSize: 12 },
	pinned: { color: "#f3b562", fontSize: 10, marginTop: 2 },
	threadLink: { color: "#9fc0ff", fontSize: 11, marginTop: 2 },
	footer: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "flex-end",
		gap: 6,
	},
	time: { color: "#9aa5b8", fontSize: 10 },
	status: { color: "#9aa5b8", fontSize: 10 },
});

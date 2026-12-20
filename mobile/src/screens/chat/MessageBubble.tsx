import { formatTime } from "@fastchat/shared/utils/chat";
import { useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import type { ChatMessage } from "../../app/hooks/useLiveData.ts";
import { useI18n } from "../../i18n/store.ts";
import { MobileAvatar } from "../common/MobileAvatar.tsx";
import { InlineKeyboard } from "./InlineKeyboard.tsx";
import { MessageAttachment } from "./MessageAttachment.tsx";
import { OsmMiniMap } from "./OsmMap.tsx";
import { ImageLightbox } from "./parts/ImageLightbox.tsx";
import { MessageText } from "./parts/markdown/MessageText.tsx";

interface MessageBubbleProps {
	item: ChatMessage;
	own: boolean;
	token: string;
	chatId: string;
	userId: string;
	selected: boolean;
	pinned: boolean;
	selectionMode?: boolean;
	focused?: boolean;
	threadId?: string;
	threadMessageCount?: number;
	authorAvatarUrl?: string;
	onPress: () => void;
	onToggleReaction: (emoji: string) => void;
	onOpenThread?: () => void;
}

function useMessagePhotos(item: ChatMessage) {
	const [photoUris, setPhotoUris] = useState<Record<string, string>>({});
	const [photoOpenId, setPhotoOpenId] = useState<string | null>(null);
	const photoFiles = (item.files ?? []).filter(
		(file) => file.fileType === "photo" || file.mimeType.startsWith("image/"),
	);
	const lightboxPhotos = photoFiles.flatMap((file) => {
		const uri = photoUris[file.id];
		return uri === undefined ? [] : [{ id: file.id, uri }];
	});
	return { lightboxPhotos, photoOpenId, setPhotoOpenId, setPhotoUris };
}

function UndecryptableText({
	reason,
	t,
}: {
	reason: ChatMessage["undecryptableReason"];
	t: ReturnType<typeof useI18n>["t"];
}) {
	return (
		<View style={styles.undecryptable}>
			<Text style={styles.undecryptableText}>
				🔒{" "}
				{reason === "identity-changed"
					? t("message.identityPending")
					: reason === "own-identity-changed"
						? t("message.ownIdentityChanged")
						: t("message.undecryptable")}
			</Text>
		</View>
	);
}

function ReplyPreview({
	replyTo,
}: {
	replyTo: NonNullable<ChatMessage["replyTo"]>;
}) {
	return (
		<View style={styles.reply}>
			<Text style={styles.replyAuthor} numberOfLines={1}>
				↪ {replyTo.fromNick}
			</Text>
			{replyTo.text !== "" ? (
				<Text style={styles.replyText} numberOfLines={2}>
					{replyTo.text}
				</Text>
			) : null}
			{(replyTo.files ?? []).length > 0 ? (
				<Text style={styles.replyText} numberOfLines={2}>
					📎 {(replyTo.files ?? []).map((file) => file.originalName).join(", ")}
				</Text>
			) : null}
			{replyTo.location !== undefined ? (
				<Text style={styles.replyText} numberOfLines={1}>
					📍 {replyTo.location.lat.toFixed(5)},{" "}
					{replyTo.location.lng.toFixed(5)}
				</Text>
			) : null}
		</View>
	);
}

function DeliveryStatus({
	item,
	own,
}: {
	item: ChatMessage;
	own: boolean;
}): string {
	if (item.status !== "sent") return item.status;
	if (!own) return "";
	if (item.deliveryStatus === "read") return "✓✓";
	if (item.deliveryStatus === "delivered") return "✓";
	return "";
}

function MessageReactions({
	reactions,
	onToggleReaction,
}: {
	reactions: NonNullable<ChatMessage["reactions"]>;
	onToggleReaction: (emoji: string) => void;
}) {
	return (
		<View style={styles.reactions}>
			{reactions.map((reaction) => (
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
	);
}

function MessageLocation({
	location,
	t,
}: {
	location: NonNullable<ChatMessage["location"]>;
	t: ReturnType<typeof useI18n>["t"];
}) {
	return (
		<Pressable
			onPress={() => {
				void Linking.openURL(
					`https://www.openstreetmap.org/?mlat=${location.lat}&mlon=${location.lng}#map=14/${location.lat}/${location.lng}`,
				);
			}}
		>
			<OsmMiniMap location={location} />
			<Text style={styles.attachment}>
				{t("Location: {{lat}}, {{lng}}", {
					lat: location.lat.toFixed(5),
					lng: location.lng.toFixed(5),
				})}
			</Text>
		</Pressable>
	);
}

export function MessageBubble({
	item,
	own,
	token,
	chatId,
	userId,
	selected,
	pinned,
	selectionMode = false,
	focused = false,
	threadId,
	threadMessageCount,
	authorAvatarUrl,
	onPress,
	onToggleReaction,
	onOpenThread,
}: MessageBubbleProps) {
	const { t } = useI18n();
	const { lightboxPhotos, photoOpenId, setPhotoOpenId, setPhotoUris } =
		useMessagePhotos(item);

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
					focused ? styles.focused : null,
				]}
				onPress={onPress}
			>
				{selectionMode ? (
					<Text style={styles.selectionMark}>{selected ? "✓" : "○"}</Text>
				) : null}
				{!own ? <Text style={styles.author}>{item.fromNick}</Text> : null}
				{item.replyTo !== undefined ? (
					<ReplyPreview replyTo={item.replyTo} />
				) : null}
				{item.undecryptable === true ? (
					<UndecryptableText reason={item.undecryptableReason} t={t} />
				) : (
					<MessageText text={item.text} />
				)}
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
						onPhotoLoaded={(uri) =>
							setPhotoUris((current) =>
								current[file.id] === uri
									? current
									: { ...current, [file.id]: uri },
							)
						}
						onOpenPhoto={() => setPhotoOpenId(file.id)}
					/>
				))}
				{item.location !== undefined ? (
					<MessageLocation location={item.location} t={t} />
				) : null}
				{item.reactions !== undefined && item.reactions.length > 0 ? (
					<MessageReactions
						reactions={item.reactions}
						onToggleReaction={onToggleReaction}
					/>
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
				{threadId !== undefined && onOpenThread !== undefined ? (
					<Pressable onPress={onOpenThread}>
						<Text style={styles.threadLink}>
							{threadMessageCount !== undefined && threadMessageCount > 0
								? `${t("message.thread")} (${threadMessageCount})`
								: t("Open thread")}
						</Text>
					</Pressable>
				) : null}
				<View style={styles.footer}>
					{item.encrypted !== true && item.undecryptable !== true ? (
						<Text
							style={styles.time}
							accessibilityLabel={t("message.notEncrypted")}
						>
							🔓
						</Text>
					) : null}
					{item.viewCount !== undefined && item.viewCount > 0 ? (
						<Text style={styles.time}>👁 {item.viewCount}</Text>
					) : null}
					<Text style={styles.time}>{formatTime(item.createdAt)}</Text>
					<Text style={styles.status}>
						<DeliveryStatus item={item} own={own} />
					</Text>
				</View>
			</Pressable>
			<ImageLightbox
				photos={lightboxPhotos}
				startId={photoOpenId}
				onClose={() => setPhotoOpenId(null)}
			/>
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
	focused: { borderColor: "#f3b562" },
	author: { color: "#9fc0ff", fontSize: 12, fontWeight: "600" },
	selectionMark: { color: "#9fc0ff", fontSize: 12, fontWeight: "700" },
	reply: {
		borderLeftWidth: 2,
		borderLeftColor: "#7aa2ff",
		paddingLeft: 6,
		marginBottom: 3,
	},
	replyAuthor: { color: "#9fc0ff", fontSize: 11, fontWeight: "600" },
	replyText: { color: "#b9c6de", fontSize: 12 },
	messageText: { color: "#f4f6fb", fontSize: 15 },
	undecryptable: {
		backgroundColor: "#222632",
		borderRadius: 6,
		paddingHorizontal: 8,
		paddingVertical: 4,
	},
	undecryptableText: {
		color: "#9aa5b8",
		fontSize: 13,
		fontStyle: "italic",
	},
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

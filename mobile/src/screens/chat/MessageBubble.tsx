import { Ionicons } from "@expo/vector-icons";
import { formatTime } from "@fastchat/shared/utils/chat";
import { useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import type { ChatMessage } from "../../app/hooks/useLiveData.ts";
import { useI18n } from "../../i18n/store.ts";
import { colors, fontSizes, radii, spacing } from "../../platform/theme.ts";
import { MobileAvatar } from "../common/MobileAvatar.tsx";
import { InlineKeyboard } from "./InlineKeyboard.tsx";
import { MessageAttachment } from "./MessageAttachment.tsx";
import { OsmMiniMap } from "./OsmMap.tsx";
import { ImageLightbox } from "./parts/image/ImageLightbox.tsx";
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
	contactAliases?: Record<string, string>;
	hideInlineKeyboard?: boolean;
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
			<Ionicons name="lock-closed-outline" size={13} color={colors.muted} />
			<Text style={styles.undecryptableText}>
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
			<View style={styles.replyRow}>
				<Ionicons name="arrow-undo-outline" size={11} color={colors.accent} />
				<Text style={styles.replyAuthor} numberOfLines={1}>
					{replyTo.fromNick}
				</Text>
			</View>
			{replyTo.text !== "" ? (
				<Text style={styles.replyText} numberOfLines={2}>
					{replyTo.text}
				</Text>
			) : null}
			{(replyTo.files ?? []).length > 0 ? (
				<View style={styles.replyRow}>
					<Ionicons name="attach-outline" size={12} color={colors.muted} />
					<Text style={styles.replyText} numberOfLines={2}>
						{(replyTo.files ?? []).map((file) => file.originalName).join(", ")}
					</Text>
				</View>
			) : null}
			{replyTo.location !== undefined ? (
				<View style={styles.replyRow}>
					<Ionicons name="location-outline" size={12} color={colors.muted} />
					<Text style={styles.replyText} numberOfLines={1}>
						{replyTo.location.lat.toFixed(5)}, {replyTo.location.lng.toFixed(5)}
					</Text>
				</View>
			) : null}
		</View>
	);
}

function DeliveryStatus({ item, own }: { item: ChatMessage; own: boolean }) {
	if (item.status !== "sent") {
		return <Text style={styles.status}>{item.status}</Text>;
	}
	if (!own) return null;
	if (item.deliveryStatus === "read") {
		return <Ionicons name="checkmark-done" size={14} color={colors.accent} />;
	}
	if (item.deliveryStatus === "delivered") {
		return <Ionicons name="checkmark" size={14} color={colors.muted} />;
	}
	return null;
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
	const [showMap, setShowMap] = useState(false);
	const coords = t("Location: {{lat}}, {{lng}}", {
		lat: location.lat.toFixed(5),
		lng: location.lng.toFixed(5),
	});
	return (
		<View style={styles.locationBox}>
			{showMap ? (
				<OsmMiniMap location={location} />
			) : (
				<Pressable
					testID="location-map-placeholder"
					style={styles.locationPlaceholder}
					onPress={() => setShowMap(true)}
				>
					<Ionicons name="map-outline" size={22} color={colors.accent} />
					<Text style={styles.attachment}>{t("message.location")}</Text>
				</Pressable>
			)}
			<Pressable
				onPress={() => {
					void Linking.openURL(
						`https://www.openstreetmap.org/?mlat=${location.lat}&mlon=${location.lng}#map=14/${location.lat}/${location.lng}`,
					);
				}}
			>
				<Text style={styles.attachment}>{coords}</Text>
				<Text style={styles.locationLink}>{t("message.openInMap")}</Text>
			</Pressable>
		</View>
	);
}

function bubbleAppearance(
	own: boolean,
	hasCodeBlock: boolean,
	selected: boolean,
	focused: boolean,
) {
	return [
		styles.bubble,
		hasCodeBlock ? styles.bubbleCode : null,
		own ? styles.bubbleOwn : styles.bubbleOther,
		selected ? styles.selected : null,
		focused ? styles.focused : null,
	];
}

// eslint-disable-next-line complexity -- screen composes multiple sections and callbacks.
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
	contactAliases,
	hideInlineKeyboard = false,
	onPress,
	onToggleReaction,
	onOpenThread,
}: MessageBubbleProps) {
	const { t } = useI18n();
	const { lightboxPhotos, photoOpenId, setPhotoOpenId, setPhotoUris } =
		useMessagePhotos(item);
	const hasCodeBlock = item.text.includes("```");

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
				style={bubbleAppearance(own, hasCodeBlock, selected, focused)}
				onPress={onPress}
			>
				{selectionMode ? (
					<View style={styles.selectionMark}>
						<Ionicons
							name={selected ? "checkmark-circle" : "ellipse-outline"}
							size={16}
							color={selected ? colors.accent : colors.muted}
						/>
					</View>
				) : null}
				{!own ? (
					<Text style={styles.author}>
						{contactAliases?.[item.fromId] ?? item.fromNick}
					</Text>
				) : null}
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
						onLongPress={onPress}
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
				{item.replyMarkup !== undefined && !hideInlineKeyboard ? (
					<InlineKeyboard
						token={token}
						chatId={chatId}
						messageId={item.id}
						markup={item.replyMarkup}
					/>
				) : null}
				{item.channelAuthorUnverified === true ? (
					<Text style={styles.authorWarning}>
						{t("message.channelAuthorUnverified")}
					</Text>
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
						<View
							style={styles.metaItem}
							accessibilityLabel={t("message.notEncrypted")}
						>
							<Ionicons
								name="lock-open-outline"
								size={12}
								color={colors.warning}
							/>
						</View>
					) : null}
					{item.viewCount !== undefined && item.viewCount > 0 ? (
						<View style={styles.metaItem}>
							<Ionicons name="eye-outline" size={12} color={colors.muted} />
							<Text style={styles.time}>{item.viewCount}</Text>
						</View>
					) : null}
					<Text style={styles.time}>{formatTime(item.createdAt)}</Text>
					<DeliveryStatus item={item} own={own} />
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
		minWidth: 0,
		borderRadius: radii.lg,
		paddingHorizontal: spacing.md,
		paddingVertical: spacing.sm,
		gap: 3,
		borderWidth: 1,
		borderColor: "transparent",
	},
	bubbleCode: { width: "82%" },
	row: {
		flexDirection: "row",
		alignItems: "flex-end",
		gap: 6,
		maxWidth: "100%",
	},
	rowOwn: { justifyContent: "flex-end" },
	rowOther: { justifyContent: "flex-start" },
	bubbleOwn: {
		backgroundColor: colors.ownBubble,
		borderBottomRightRadius: 6,
	},
	bubbleOther: {
		backgroundColor: colors.surface,
		borderBottomLeftRadius: 6,
	},
	selected: { borderColor: colors.accent },
	focused: { borderColor: colors.warning },
	author: { color: "#9fc0ff", fontSize: 12, fontWeight: "600" },
	authorWarning: { color: colors.warning, fontSize: 10, marginTop: 2 },
	selectionMark: { marginBottom: 2 },
	reply: {
		borderLeftWidth: 2,
		borderLeftColor: colors.accent,
		paddingLeft: 7,
		marginBottom: 3,
		gap: 2,
	},
	replyRow: { flexDirection: "row", alignItems: "center", gap: 4 },
	replyAuthor: {
		color: "#9fc0ff",
		fontSize: 11,
		fontWeight: "600",
		flexShrink: 1,
	},
	replyText: { color: "#b9c6de", fontSize: 12, flexShrink: 1 },
	messageText: { color: colors.text, fontSize: fontSizes.md },
	undecryptable: {
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		backgroundColor: colors.surfaceRaised,
		borderRadius: radii.sm,
		paddingHorizontal: spacing.sm,
		paddingVertical: spacing.xs,
	},
	undecryptableText: {
		color: colors.muted,
		fontSize: fontSizes.sm,
		fontStyle: "italic",
		flexShrink: 1,
	},
	edited: { color: colors.muted, fontSize: 10 },
	attachment: { color: "#b9c6de", fontSize: 12, marginTop: 2 },
	locationBox: { gap: 4 },
	locationPlaceholder: {
		height: 140,
		borderRadius: 12,
		backgroundColor: colors.surfaceRaised,
		alignItems: "center",
		justifyContent: "center",
		gap: 6,
	},
	locationLink: { color: colors.accent, fontSize: 12, fontWeight: "600" },
	reactions: {
		flexDirection: "row",
		flexWrap: "wrap",
		gap: spacing.xs,
		marginTop: spacing.xs,
	},
	reactionChip: {
		backgroundColor: colors.surfaceRaised,
		borderRadius: radii.pill,
		paddingHorizontal: 7,
		paddingVertical: 3,
	},
	reactionMine: { backgroundColor: "#355c9e" },
	reactionText: { color: "#e7edfa", fontSize: 12 },
	pinned: { color: colors.warning, fontSize: 10, marginTop: 2 },
	threadLink: { color: "#9fc0ff", fontSize: 11, marginTop: 2 },
	footer: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "flex-end",
		gap: 5,
		marginTop: 1,
	},
	metaItem: { flexDirection: "row", alignItems: "center", gap: 3 },
	time: { color: colors.muted, fontSize: 10 },
	status: { color: colors.muted, fontSize: 10 },
});

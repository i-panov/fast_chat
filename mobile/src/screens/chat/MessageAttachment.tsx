import { Ionicons } from "@expo/vector-icons";
import type { FileInfo, Message } from "@fastchat/shared/types/api";
import { formatSize } from "@fastchat/shared/utils/files";
import { type ComponentProps, useEffect, useState } from "react";
import {
	Alert,
	Image,
	Modal,
	Pressable,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useMobileAttachment } from "../../app/hooks/media/useMobileAttachment.ts";
import { useI18n } from "../../i18n/store.ts";
import { openLocalFile } from "../../platform/localFileIntents.ts";
import { colors, fontSizes, radii, spacing } from "../../platform/theme.ts";
import { AudioAttachment } from "./media/AudioAttachment.tsx";
import { FileProgressRing } from "./media/FileProgressRing.tsx";
import { VideoAttachment, VideoPreview } from "./media/VideoAttachment.tsx";

interface MessageAttachmentProps {
	token: string;
	userId: string;
	message: Message;
	file: FileInfo;
	onPhotoLoaded?: (uri: string) => void;
	onOpenPhoto?: (uri: string) => void;
	onLongPress?: () => void;
}

// Media above this size waits for an explicit tap instead of decoding a
// huge bitmap / loading a long video while the list scrolls.
const MAX_AUTO_PREVIEW_BYTES = 20 * 1024 * 1024;

function fileIconFor(file: FileInfo): ComponentProps<typeof Ionicons>["name"] {
	if (file.fileType === "photo" || file.mimeType.startsWith("image/")) {
		return "image-outline";
	}
	if (file.fileType === "video" || file.mimeType.startsWith("video/")) {
		return "videocam-outline";
	}
	if (file.fileType === "audio" || file.mimeType.startsWith("audio/")) {
		return "musical-notes-outline";
	}
	const lower = file.originalName.toLowerCase();
	if (
		lower.endsWith(".zip") ||
		lower.endsWith(".rar") ||
		lower.endsWith(".7z")
	) {
		return "archive-outline";
	}
	return "document-text-outline";
}

function FileCard({
	file,
	status,
	progress,
	indeterminate,
	onPress,
	onLongPress,
}: {
	file: FileInfo;
	status: "idle" | "downloading" | "decrypting" | "ready" | "error";
	progress: number;
	indeterminate: boolean;
	onPress: () => void;
	onLongPress?: () => void;
}) {
	const { t } = useI18n();
	const downloading = status === "downloading" || status === "decrypting";
	const cached = status === "ready";
	return (
		<Pressable
			testID={`attachment-open-${file.id}`}
			style={({ pressed }) => [
				styles.fileCard,
				pressed && styles.fileCardPressed,
			]}
			accessibilityRole="button"
			accessibilityLabel={`${t("Open")} ${file.originalName}`}
			onPress={onPress}
			onLongPress={onLongPress}
		>
			<View style={styles.iconWrap}>
				<View style={styles.fileIcon}>
					<Ionicons name={fileIconFor(file)} size={22} color={colors.accent} />
				</View>
				{downloading ? (
					<View style={styles.ringOverlay}>
						<FileProgressRing
							progress={progress}
							indeterminate={indeterminate}
							size={48}
							stroke={3}
						/>
					</View>
				) : null}
				{cached ? (
					<View style={styles.checkBadge}>
						<Ionicons name="checkmark" size={11} color="#fff" />
					</View>
				) : null}
			</View>
			<View style={styles.fileInfo}>
				<Text style={styles.fileName} numberOfLines={2}>
					{file.originalName}
				</Text>
				<Text style={styles.fileMeta}>
					{formatSize(file.size)}
					{downloading
						? ` · ${indeterminate ? "…" : `${Math.round(progress * 100)}%`}`
						: ""}
				</Text>
			</View>
		</Pressable>
	);
}

function PhotoPreview({
	uri,
	onPress,
	onLongPress,
}: {
	uri: string;
	onPress: () => void;
	onLongPress?: () => void;
}) {
	return (
		<Pressable onPress={onPress} onLongPress={onLongPress}>
			<Image
				source={{ uri }}
				style={styles.image}
				resizeMode="cover"
				resizeMethod="resize"
			/>
		</Pressable>
	);
}

function MediaModals(props: {
	uri: string | null;
	file: FileInfo;
	lightbox: boolean;
	videoOpen: boolean;
	onCloseLightbox: () => void;
	onCloseVideo: () => void;
}) {
	const { t } = useI18n();
	return (
		<>
			<Modal
				visible={props.lightbox && props.uri !== null}
				transparent
				animationType="fade"
				onRequestClose={props.onCloseLightbox}
			>
				<Pressable style={styles.lightbox} onPress={props.onCloseLightbox}>
					{props.uri !== null ? (
						<Image
							source={{ uri: props.uri }}
							style={styles.lightboxImage}
							resizeMode="contain"
							resizeMethod="resize"
						/>
					) : null}
				</Pressable>
			</Modal>
			<Modal
				visible={props.videoOpen && props.uri !== null}
				transparent
				animationType="fade"
				onRequestClose={props.onCloseVideo}
			>
				<View style={styles.videoModal}>
					<Pressable
						testID="video-modal-close"
						style={styles.videoCloseButton}
						onPress={props.onCloseVideo}
					>
						<Text style={styles.buttonText}>{t("Close")}</Text>
					</Pressable>
					{props.uri !== null ? (
						<VideoAttachment uri={props.uri} style={styles.videoModalPlayer} />
					) : null}
				</View>
			</Modal>
		</>
	);
}

export function MessageAttachment({
	token,
	userId,
	message,
	file,
	onPhotoLoaded,
	onOpenPhoto,
	onLongPress,
}: MessageAttachmentProps) {
	const { t } = useI18n();
	const isImage =
		file.fileType === "photo" || file.mimeType.startsWith("image/");
	const isVideo =
		file.fileType === "video" || file.mimeType.startsWith("video/");
	const isAudio =
		file.fileType === "audio" || file.mimeType.startsWith("audio/");
	const isMedia = isImage || isVideo || isAudio;
	const autoLoad = isMedia && (file.size ?? 0) <= MAX_AUTO_PREVIEW_BYTES;
	const { uri, status, progress, indeterminate, error, load } =
		useMobileAttachment({
			token,
			userId,
			message,
			file,
			autoLoad,
		});
	const [lightbox, setLightbox] = useState(false);
	const [videoOpen, setVideoOpen] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);

	useEffect(() => {
		if (isImage && uri !== null) onPhotoLoaded?.(uri);
	}, [isImage, onPhotoLoaded, uri]);

	async function openAttachment(): Promise<void> {
		if (status === "downloading" || status === "decrypting") return;
		setActionError(null);
		try {
			const ready = await load({ notify: true });
			if (ready === null) return;
			if (isImage) {
				if (onOpenPhoto !== undefined) onOpenPhoto(ready);
				else setLightbox(true);
				return;
			}
			if (isVideo) {
				setVideoOpen(true);
				return;
			}
			if (isAudio) return;
			const opened = await openLocalFile(ready, file.mimeType);
			if (!opened) throw new Error(t("media.noFileHandler"));
		} catch (err) {
			const message =
				err instanceof Error ? err.message : t("Could not open attachment");
			setActionError(message);
			Alert.alert(t("Could not open attachment"), message);
		}
	}

	const showCard = isMedia ? uri === null : true;
	const shownError = actionError ?? error;

	return (
		<View style={styles.container}>
			{isImage && uri !== null ? (
				<PhotoPreview
					uri={uri}
					onLongPress={onLongPress}
					onPress={() => {
						if (onOpenPhoto !== undefined) onOpenPhoto(uri);
						else setLightbox(true);
					}}
				/>
			) : null}
			{isVideo && uri !== null ? (
				<Pressable
					testID={`video-preview-${file.id}`}
					onLongPress={onLongPress}
					onPress={() => setVideoOpen(true)}
				>
					<VideoPreview uri={uri} />
				</Pressable>
			) : null}
			{isAudio && uri !== null ? (
				<AudioAttachment uri={uri} file={file} />
			) : null}
			{showCard ? (
				<FileCard
					file={file}
					status={status}
					progress={progress}
					indeterminate={indeterminate}
					onPress={() => {
						void openAttachment();
					}}
					onLongPress={onLongPress}
				/>
			) : null}
			{shownError !== null ? (
				<Text style={styles.error}>{shownError}</Text>
			) : null}
			<MediaModals
				uri={uri}
				file={file}
				lightbox={lightbox}
				videoOpen={videoOpen}
				onCloseLightbox={() => setLightbox(false)}
				onCloseVideo={() => setVideoOpen(false)}
			/>
		</View>
	);
}

const styles = StyleSheet.create({
	container: { marginTop: 4, gap: 4 },
	image: {
		width: 220,
		height: 160,
		borderRadius: radii.md,
		backgroundColor: "#11141a",
	},
	fileCard: {
		flexDirection: "row",
		alignItems: "center",
		gap: spacing.md,
		backgroundColor: "rgba(255,255,255,0.06)",
		borderRadius: radii.md,
		borderWidth: 1,
		borderColor: "rgba(255,255,255,0.08)",
		padding: spacing.sm,
		minWidth: 210,
	},
	fileCardPressed: { backgroundColor: "rgba(255,255,255,0.11)" },
	iconWrap: {
		width: 44,
		height: 44,
		alignItems: "center",
		justifyContent: "center",
	},
	fileIcon: {
		width: 44,
		height: 44,
		borderRadius: radii.pill,
		backgroundColor: "rgba(122,162,255,0.14)",
		alignItems: "center",
		justifyContent: "center",
	},
	ringOverlay: {
		position: "absolute",
		left: -2,
		top: -2,
		width: 48,
		height: 48,
	},
	checkBadge: {
		position: "absolute",
		right: -2,
		bottom: -2,
		width: 17,
		height: 17,
		borderRadius: radii.pill,
		backgroundColor: colors.success,
		alignItems: "center",
		justifyContent: "center",
		borderWidth: 1.5,
		borderColor: colors.surface,
	},
	fileInfo: { flex: 1, minWidth: 0, gap: 2 },
	fileName: {
		color: colors.text,
		fontSize: fontSizes.sm,
		fontWeight: "600",
	},
	fileMeta: { color: "#b9c6de", fontSize: fontSizes.xs },
	error: { color: colors.dangerSoft, fontSize: fontSizes.xs },
	buttonText: { color: "#9fc0ff", fontSize: fontSizes.sm, fontWeight: "600" },
	lightbox: {
		flex: 1,
		backgroundColor: "rgba(0,0,0,0.92)",
		justifyContent: "center",
		alignItems: "center",
		padding: spacing.md,
	},
	lightboxImage: { width: "100%", height: "80%" },
	videoModal: {
		flex: 1,
		backgroundColor: "rgba(0,0,0,0.92)",
		justifyContent: "center",
		alignItems: "center",
		padding: spacing.lg,
		gap: spacing.md,
	},
	videoModalPlayer: { width: "100%", height: 280, marginTop: 0 },
	videoCloseButton: {
		backgroundColor: colors.surfaceRaised,
		borderRadius: radii.sm,
		paddingHorizontal: spacing.md,
		paddingVertical: 6,
		alignSelf: "flex-end",
	},
});

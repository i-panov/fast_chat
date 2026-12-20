import type { FileInfo, Message } from "@fastchat/shared/types/api";
import { formatSize } from "@fastchat/shared/utils/files";
import { File as ExpoFile } from "expo-file-system";
import { useEffect, useState } from "react";
import {
	ActivityIndicator,
	Image,
	Modal,
	Pressable,
	Share,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useMobileAttachment } from "../../app/hooks/media/useMobileAttachment.ts";
import { useI18n } from "../../i18n/store.ts";
import { AudioAttachment } from "./media/AudioAttachment.tsx";
import { VideoAttachment, VideoPreview } from "./media/VideoAttachment.tsx";

interface MessageAttachmentProps {
	token: string;
	userId: string;
	message: Message;
	file: FileInfo;
	onPhotoLoaded?: (uri: string) => void;
	onOpenPhoto?: (uri: string) => void;
}

// Media above this size waits for an explicit tap instead of decoding a
// huge bitmap / loading a long video while the list scrolls.
const MAX_AUTO_PREVIEW_BYTES = 20 * 1024 * 1024;

function PhotoPreview({ uri, onPress }: { uri: string; onPress: () => void }) {
	return (
		<Pressable onPress={onPress}>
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
	const { uri, error, loading, load } = useMobileAttachment({
		token,
		userId,
		message,
		file,
		autoLoad,
	});
	const [lightbox, setLightbox] = useState(false);
	const [videoOpen, setVideoOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);

	useEffect(() => {
		if (isImage && uri !== null) onPhotoLoaded?.(uri);
	}, [isImage, onPhotoLoaded, uri]);

	async function openFile(share: boolean): Promise<void> {
		if (busy) return;
		setBusy(true);
		setActionError(null);
		try {
			const ready = uri ?? (await load());
			if (ready === null) return;
			if (share) {
				await Share.share({ url: ready, message: file.originalName });
				return;
			}
			const local = new ExpoFile(ready);
			if (!local.exists) {
				throw new Error(t("Could not open attachment"));
			}
			await local.preview();
		} catch (err) {
			setActionError(
				err instanceof Error ? err.message : t("Could not open attachment"),
			);
		} finally {
			setBusy(false);
		}
	}

	return (
		<View style={styles.container}>
			{isImage && uri !== null ? (
				<PhotoPreview
					uri={uri}
					onPress={() => {
						if (onOpenPhoto !== undefined) onOpenPhoto(uri);
						else setLightbox(true);
					}}
				/>
			) : null}
			{(isImage || isVideo) && uri === null && loading ? (
				<View style={styles.imagePlaceholder}>
					<ActivityIndicator color="#7aa2ff" />
				</View>
			) : null}
			{isVideo && uri !== null ? (
				<Pressable
					testID={`video-preview-${file.id}`}
					onPress={() => setVideoOpen(true)}
				>
					<VideoPreview uri={uri} />
				</Pressable>
			) : null}
			{isAudio && uri !== null ? (
				<AudioAttachment uri={uri} file={file} />
			) : null}
			{!isAudio ? (
				<Text style={styles.caption}>
					{file.fileType}: {file.originalName} ({formatSize(file.size)})
				</Text>
			) : null}
			<View style={styles.actions}>
				{uri === null && !loading ? (
					<Pressable
						style={styles.button}
						disabled={busy}
						onPress={() => {
							void load();
						}}
					>
						<Text style={styles.buttonText}>{t("media.saveOffline")}</Text>
					</Pressable>
				) : null}
				{uri !== null ? (
					<Text style={styles.saved}>{t("media.savedOffline")}</Text>
				) : null}
				{isMedia && uri === null && !loading ? (
					<Pressable
						style={styles.button}
						disabled={busy}
						onPress={() => {
							void load();
						}}
					>
						<Text style={styles.buttonText}>{t("Load preview")}</Text>
					</Pressable>
				) : null}
				<Pressable
					style={styles.button}
					disabled={busy}
					onPress={() => {
						void openFile(false);
					}}
				>
					{busy ? (
						<ActivityIndicator color="#7aa2ff" size="small" />
					) : (
						<Text style={styles.buttonText}>{t("Open")}</Text>
					)}
				</Pressable>
				<Pressable
					style={styles.button}
					disabled={busy}
					onPress={() => {
						void openFile(true);
					}}
				>
					<Text style={styles.buttonText}>{t("Share")}</Text>
				</Pressable>
			</View>
			{error !== null ? <Text style={styles.error}>{error}</Text> : null}
			{actionError !== null ? (
				<Text style={styles.error}>{actionError}</Text>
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
		borderRadius: 10,
		backgroundColor: "#11141a",
	},
	imagePlaceholder: {
		width: 220,
		height: 160,
		borderRadius: 10,
		backgroundColor: "#11141a",
		alignItems: "center",
		justifyContent: "center",
	},
	caption: { color: "#b9c6de", fontSize: 12 },
	actions: { flexDirection: "row", gap: 6, flexWrap: "wrap" },
	button: {
		backgroundColor: "#1f2430",
		borderRadius: 8,
		paddingHorizontal: 9,
		paddingVertical: 5,
	},
	buttonText: { color: "#9fc0ff", fontSize: 12, fontWeight: "600" },
	error: { color: "#ff8a8a", fontSize: 11 },
	saved: { color: "#51cf66", fontSize: 11, alignSelf: "center" },
	lightbox: {
		flex: 1,
		backgroundColor: "rgba(0,0,0,0.92)",
		justifyContent: "center",
		alignItems: "center",
		padding: 12,
	},
	lightboxImage: { width: "100%", height: "80%" },
	videoModal: {
		flex: 1,
		backgroundColor: "rgba(0,0,0,0.92)",
		justifyContent: "center",
		alignItems: "center",
		padding: 16,
		gap: 12,
	},
	videoModalPlayer: { width: "100%", height: 280, marginTop: 0 },
	videoCloseButton: {
		backgroundColor: "#1f2430",
		borderRadius: 8,
		paddingHorizontal: 12,
		paddingVertical: 6,
		alignSelf: "flex-end",
	},
});

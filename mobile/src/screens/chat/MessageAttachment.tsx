import type { FileInfo, Message } from "@fastchat/shared/types/api";
import { formatSize } from "@fastchat/shared/utils/files";
import { File as ExpoFile } from "expo-file-system";
import { useState } from "react";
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
import { useMobileAttachment } from "../../app/hooks/useMobileAttachment.ts";
import { useI18n } from "../../i18n/store.ts";

interface MessageAttachmentProps {
	token: string;
	userId: string;
	message: Message;
	file: FileInfo;
}

// Photos above this size wait for an explicit tap instead of decoding a
// huge bitmap while the list scrolls.
const MAX_AUTO_IMAGE_BYTES = 20 * 1024 * 1024;

export function MessageAttachment({
	token,
	userId,
	message,
	file,
}: MessageAttachmentProps) {
	const { t } = useI18n();
	const isImage =
		file.fileType === "photo" || file.mimeType.startsWith("image/");
	const autoLoad = isImage && (file.size ?? 0) <= MAX_AUTO_IMAGE_BYTES;
	const { uri, error, loading, load } = useMobileAttachment({
		token,
		userId,
		message,
		file,
		autoLoad,
	});
	const [lightbox, setLightbox] = useState(false);
	const [busy, setBusy] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);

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
				<Pressable onPress={() => setLightbox(true)}>
					<Image
						source={{ uri }}
						style={styles.image}
						resizeMode="cover"
						resizeMethod="resize"
					/>
				</Pressable>
			) : null}
			{isImage && uri === null && loading ? (
				<View style={styles.imagePlaceholder}>
					<ActivityIndicator color="#7aa2ff" />
				</View>
			) : null}
			<Text style={styles.caption}>
				{file.fileType}: {file.originalName} ({formatSize(file.size)})
			</Text>
			<View style={styles.actions}>
				{isImage && uri === null && !loading ? (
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
			<Modal
				visible={lightbox && uri !== null}
				transparent
				animationType="fade"
				onRequestClose={() => setLightbox(false)}
			>
				<Pressable style={styles.lightbox} onPress={() => setLightbox(false)}>
					{uri !== null ? (
						<Image
							source={{ uri }}
							style={styles.lightboxImage}
							resizeMode="contain"
							resizeMethod="resize"
						/>
					) : null}
				</Pressable>
			</Modal>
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
	lightbox: {
		flex: 1,
		backgroundColor: "rgba(0,0,0,0.92)",
		justifyContent: "center",
		alignItems: "center",
		padding: 12,
	},
	lightboxImage: { width: "100%", height: "80%" },
});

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

export function MessageAttachment({
	token,
	userId,
	message,
	file,
}: MessageAttachmentProps) {
	const { t } = useI18n();
	const { uri, error } = useMobileAttachment({
		token,
		userId,
		message,
		file,
	});
	const [lightbox, setLightbox] = useState(false);
	const [busy, setBusy] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);
	const isImage =
		file.fileType === "photo" || file.mimeType.startsWith("image/");

	async function openFile(share: boolean): Promise<void> {
		if (uri === null || busy) return;
		setBusy(true);
		setActionError(null);
		try {
			if (share) {
				await Share.share({ url: uri, message: file.originalName });
				return;
			}
			const local = new ExpoFile(uri);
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
					<Image source={{ uri }} style={styles.image} resizeMode="cover" />
				</Pressable>
			) : null}
			<Text style={styles.caption}>
				{file.fileType}: {file.originalName} ({formatSize(file.size)})
			</Text>
			{uri !== null && error === null ? (
				<View style={styles.actions}>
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
			) : null}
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
	caption: { color: "#b9c6de", fontSize: 12 },
	actions: { flexDirection: "row", gap: 6 },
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

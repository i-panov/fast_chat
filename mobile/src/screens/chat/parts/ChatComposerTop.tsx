import { Ionicons } from "@expo/vector-icons";
import type {
	Location as ApiLocation,
	FileInfo,
} from "@fastchat/shared/types/api";
import { formatSize } from "@fastchat/shared/utils/files";
import {
	Image,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useI18n } from "../../../i18n/store.ts";

export interface ComposerReplyTarget {
	fromNick: string;
	text: string;
	files?: FileInfo[];
	location?: ApiLocation;
}

export interface ComposerPendingFile {
	id: string;
	originalName: string;
	size?: number;
	fileType?: "photo" | "video" | "audio" | "file";
	blobUrl?: string;
	localUri?: string;
}

function PendingFileChip({
	file,
	onRemove,
	removeLabel,
}: {
	file: ComposerPendingFile;
	onRemove?: (id: string) => void;
	removeLabel: string;
}) {
	const previewUri = file.localUri ?? file.blobUrl;
	const isPhoto = file.fileType === "photo" && previewUri !== undefined;
	return (
		<View style={styles.fileChip}>
			{isPhoto ? (
				<Image source={{ uri: previewUri }} style={styles.fileThumb} />
			) : (
				<View style={styles.fileIconBox}>
					<Ionicons
						name={
							file.fileType === "video"
								? "videocam-outline"
								: file.fileType === "audio"
									? "musical-notes-outline"
									: "document-text-outline"
						}
						size={20}
						color="#909296"
					/>
				</View>
			)}
			<View style={styles.fileInfo}>
				<Text style={styles.fileName} numberOfLines={1}>
					{file.originalName}
				</Text>
				{file.size !== undefined ? (
					<Text style={styles.fileSize}>{formatSize(file.size)}</Text>
				) : null}
			</View>
			<Pressable
				style={styles.closeHit}
				hitSlop={8}
				accessibilityLabel={removeLabel}
				onPress={() => {
					onRemove?.(file.id);
				}}
			>
				<Ionicons name="close" size={16} color="#909296" />
			</Pressable>
		</View>
	);
}

export function ComposerTop({
	typingText,
	editing,
	onCancelEdit,
	replyTo,
	onCancelReply,
	pendingLocation,
	onClearLocation,
	pendingFiles,
	onRemoveFile,
	editingFiles,
	editingLocation,
	onRemoveEditingFile,
	onRemoveEditingLocation,
}: {
	typingText?: string | null;
	editing: boolean;
	onCancelEdit: () => void;
	replyTo: ComposerReplyTarget | null;
	onCancelReply: () => void;
	pendingLocation?: { lat: number; lng: number } | null;
	onClearLocation?: () => void;
	pendingFiles?: ComposerPendingFile[];
	onRemoveFile?: (id: string) => void;
	editingFiles?: FileInfo[];
	editingLocation?: ApiLocation | null;
	onRemoveEditingFile?: (id: string) => void;
	onRemoveEditingLocation?: () => void;
}) {
	const { t } = useI18n();
	return (
		<>
			{typingText !== null && typingText !== undefined ? (
				<Text style={styles.typing}>{typingText}</Text>
			) : null}
			{editing ? (
				<View style={styles.banner}>
					<Text style={styles.bannerTitle}>{t("input.editBanner")}</Text>
					<Pressable
						style={styles.closeHit}
						hitSlop={8}
						accessibilityLabel={t("input.cancelEdit")}
						onPress={onCancelEdit}
					>
						<Ionicons name="close" size={16} color="#909296" />
					</Pressable>
				</View>
			) : null}
			{replyTo !== null ? (
				<View style={styles.banner}>
					<View style={styles.bannerBody}>
						<Text style={styles.bannerTitle} numberOfLines={1}>
							{t("input.replyingTo", { nick: replyTo.fromNick })}
						</Text>
						{replyTo.text.trim() !== "" ? (
							<Text style={styles.bannerSubtitle} numberOfLines={1}>
								{replyTo.text}
							</Text>
						) : null}
						{(replyTo.files ?? []).length > 0 ? (
							<View style={styles.bannerRow}>
								<Ionicons name="attach-outline" size={12} color="#909296" />
								<Text style={styles.bannerSubtitle} numberOfLines={1}>
									{(replyTo.files ?? [])
										.map((file) => file.originalName)
										.join(", ")}
								</Text>
							</View>
						) : null}
						{replyTo.location !== undefined ? (
							<View style={styles.bannerRow}>
								<Ionicons name="location-outline" size={12} color="#909296" />
								<Text style={styles.bannerSubtitle} numberOfLines={1}>
									{replyTo.location.lat.toFixed(5)},{" "}
									{replyTo.location.lng.toFixed(5)}
								</Text>
							</View>
						) : null}
					</View>
					<Pressable
						style={styles.closeHit}
						hitSlop={8}
						accessibilityLabel={t("input.cancelReply")}
						onPress={onCancelReply}
					>
						<Ionicons name="close" size={16} color="#909296" />
					</Pressable>
				</View>
			) : null}
			{(pendingLocation !== null && pendingLocation !== undefined) ||
			(pendingFiles !== undefined && pendingFiles.length > 0) ||
			(editingFiles !== undefined && editingFiles.length > 0) ||
			(editingLocation !== null && editingLocation !== undefined) ? (
				<View style={styles.attachmentsBar}>
					<ScrollView
						horizontal
						showsHorizontalScrollIndicator={false}
						contentContainerStyle={styles.attachmentsRow}
					>
						{editingLocation !== null && editingLocation !== undefined ? (
							<View style={styles.fileChip}>
								<View style={styles.fileIconBox}>
									<Ionicons name="location-outline" size={20} color="#909296" />
								</View>
								<View style={styles.fileInfo}>
									<Text style={styles.fileName} numberOfLines={1}>
										{t("Location: {{lat}}, {{lng}}", {
											lat: editingLocation.lat.toFixed(5),
											lng: editingLocation.lng.toFixed(5),
										})}
									</Text>
								</View>
								<Pressable
									testID="editing-location-remove"
									style={styles.closeHit}
									hitSlop={8}
									accessibilityLabel={t("Remove")}
									onPress={onRemoveEditingLocation}
								>
									<Ionicons name="close" size={16} color="#909296" />
								</Pressable>
							</View>
						) : null}
						{(editingFiles ?? []).map((file) => (
							<View key={file.id} style={styles.fileChip}>
								<View style={styles.fileIconBox}>
									<Ionicons
										name="document-text-outline"
										size={20}
										color="#909296"
									/>
								</View>
								<View style={styles.fileInfo}>
									<Text style={styles.fileName} numberOfLines={1}>
										{file.originalName}
									</Text>
								</View>
								<Pressable
									testID={`editing-file-remove-${file.id}`}
									style={styles.closeHit}
									hitSlop={8}
									accessibilityLabel={t("Remove")}
									onPress={() => onRemoveEditingFile?.(file.id)}
								>
									<Ionicons name="close" size={16} color="#909296" />
								</Pressable>
							</View>
						))}
						{pendingLocation !== null && pendingLocation !== undefined ? (
							<View style={styles.fileChip}>
								<View style={styles.fileIconBox}>
									<Ionicons name="location-outline" size={20} color="#909296" />
								</View>
								<View style={styles.fileInfo}>
									<Text style={styles.fileName} numberOfLines={1}>
										{t("Location: {{lat}}, {{lng}}", {
											lat: pendingLocation.lat.toFixed(5),
											lng: pendingLocation.lng.toFixed(5),
										})}
									</Text>
								</View>
								<Pressable
									style={styles.closeHit}
									hitSlop={8}
									accessibilityLabel={t("Remove")}
									onPress={onClearLocation}
								>
									<Ionicons name="close" size={16} color="#909296" />
								</Pressable>
							</View>
						) : null}
						{(pendingFiles ?? []).map((file) => (
							<PendingFileChip
								key={file.id}
								file={file}
								onRemove={onRemoveFile}
								removeLabel={t("Remove")}
							/>
						))}
					</ScrollView>
				</View>
			) : null}
		</>
	);
}

const styles = StyleSheet.create({
	typing: {
		color: "#8f98ab",
		fontSize: 12,
		paddingHorizontal: 12,
		paddingBottom: 4,
	},
	banner: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		gap: 8,
		paddingHorizontal: 12,
		paddingVertical: 8,
		borderTopWidth: 1,
		borderTopColor: "#2c2e33",
		backgroundColor: "#25262b",
	},
	bannerBody: { flex: 1, minWidth: 0, gap: 2 },
	bannerRow: { flexDirection: "row", alignItems: "center", gap: 4 },
	bannerTitle: { color: "#74c0fc", fontSize: 12 },
	bannerSubtitle: { color: "#909296", fontSize: 12, flexShrink: 1 },
	attachmentsBar: {
		borderTopWidth: 1,
		borderTopColor: "#2c2e33",
		backgroundColor: "#25262b",
		paddingVertical: 8,
	},
	attachmentsRow: {
		paddingHorizontal: 12,
		gap: 8,
		alignItems: "center",
	},
	fileChip: {
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		backgroundColor: "#2c2e33",
		borderRadius: 8,
		paddingHorizontal: 8,
		paddingVertical: 6,
		maxWidth: 220,
	},
	fileThumb: { width: 32, height: 32, borderRadius: 4 },
	fileIconBox: {
		width: 32,
		height: 32,
		borderRadius: 4,
		backgroundColor: "#373a40",
		alignItems: "center",
		justifyContent: "center",
	},
	fileInfo: { flexShrink: 1, minWidth: 0 },
	fileName: { color: "#f1f3f5", fontSize: 12 },
	fileSize: { color: "#909296", fontSize: 11 },
	closeHit: { padding: 2 },
});

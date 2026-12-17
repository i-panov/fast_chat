import { Ionicons } from "@expo/vector-icons";
import { formatSize } from "@fastchat/shared/utils/files";
import { useState } from "react";
import {
	ActivityIndicator,
	Image,
	Modal,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { useI18n } from "../../i18n/store.ts";

export interface ComposerReplyTarget {
	fromNick: string;
	text: string;
}

export type ComposerAttachmentKind = "file" | "photo" | "video" | "audio";

export interface ComposerPendingFile {
	id: string;
	originalName: string;
	size?: number;
	fileType?: "photo" | "video" | "audio" | "file";
	blobUrl?: string;
	localUri?: string;
}

interface ChatComposerProps {
	text: string;
	onChangeText: (value: string) => void;
	onSend: () => void;
	sending: boolean;
	placeholder: string;
	editing: boolean;
	onCancelEdit: () => void;
	replyTo: ComposerReplyTarget | null;
	onCancelReply: () => void;
	typingText?: string | null;
	onBlur?: () => void;
	onAttachLocation?: () => void;
	pendingLocation?: { lat: number; lng: number } | null;
	onClearLocation?: () => void;
	pendingFiles?: ComposerPendingFile[];
	onPickFiles?: (kind: ComposerAttachmentKind) => void;
	onRemoveFile?: (id: string) => void;
	canSend?: boolean;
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

function AttachMenu({
	visible,
	onClose,
	onPick,
	onPickLocation,
}: {
	visible: boolean;
	onClose: () => void;
	onPick: (kind: ComposerAttachmentKind) => void;
	onPickLocation?: () => void;
}) {
	const { t } = useI18n();
	const items: Array<{
		kind: ComposerAttachmentKind;
		label: string;
		icon: React.ComponentProps<typeof Ionicons>["name"];
	}> = [
		{ kind: "file", label: t("input.menuFile"), icon: "document-text-outline" },
		{ kind: "photo", label: t("input.attachPhoto"), icon: "image-outline" },
		{ kind: "video", label: t("input.attachVideo"), icon: "videocam-outline" },
		{
			kind: "audio",
			label: t("input.attachAudio"),
			icon: "musical-notes-outline",
		},
	];
	return (
		<Modal
			visible={visible}
			transparent
			animationType="fade"
			onRequestClose={onClose}
		>
			<Pressable style={styles.menuBackdrop} onPress={onClose}>
				<View style={styles.menu}>
					{items.map((item) => (
						<Pressable
							key={item.kind}
							style={styles.menuItem}
							onPress={() => onPick(item.kind)}
						>
							<Ionicons name={item.icon} size={20} color="#ced4da" />
							<Text style={styles.menuText}>{item.label}</Text>
						</Pressable>
					))}
					{onPickLocation !== undefined ? (
						<Pressable style={styles.menuItem} onPress={onPickLocation}>
							<Ionicons name="location-outline" size={20} color="#ced4da" />
							<Text style={styles.menuText}>{t("input.menuLocation")}</Text>
						</Pressable>
					) : null}
				</View>
			</Pressable>
		</Modal>
	);
}

function ComposerTop({
	typingText,
	editing,
	onCancelEdit,
	replyTo,
	onCancelReply,
	pendingLocation,
	onClearLocation,
	pendingFiles,
	onRemoveFile,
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
			(pendingFiles !== undefined && pendingFiles.length > 0) ? (
				<View style={styles.attachmentsBar}>
					<ScrollView
						horizontal
						showsHorizontalScrollIndicator={false}
						contentContainerStyle={styles.attachmentsRow}
					>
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

export function ChatComposer({
	text,
	onChangeText,
	onSend,
	sending,
	placeholder,
	editing,
	onCancelEdit,
	replyTo,
	onCancelReply,
	typingText,
	onBlur,
	onAttachLocation,
	pendingLocation,
	onClearLocation,
	pendingFiles,
	onPickFiles,
	onRemoveFile,
	canSend = text.trim() !== "",
}: ChatComposerProps) {
	const { t } = useI18n();
	const [menuOpen, setMenuOpen] = useState(false);

	function pick(kind: ComposerAttachmentKind): void {
		setMenuOpen(false);
		onPickFiles?.(kind);
	}

	function pickLocation(): void {
		setMenuOpen(false);
		onAttachLocation?.();
	}

	const hasTopBanner =
		(typingText !== null && typingText !== undefined) ||
		editing ||
		replyTo !== null ||
		(pendingLocation !== null && pendingLocation !== undefined) ||
		(pendingFiles !== undefined && pendingFiles.length > 0);

	return (
		<View style={styles.root}>
			<ComposerTop
				typingText={typingText}
				editing={editing}
				onCancelEdit={onCancelEdit}
				replyTo={replyTo}
				onCancelReply={onCancelReply}
				pendingLocation={pendingLocation}
				onClearLocation={onClearLocation}
				pendingFiles={pendingFiles}
				onRemoveFile={onRemoveFile}
			/>
			<View style={[styles.form, hasTopBanner ? styles.formNoBorder : null]}>
				{onPickFiles !== undefined ? (
					<Pressable
						testID="chat-attach"
						style={styles.attachButton}
						hitSlop={6}
						accessibilityLabel={t("input.attachFile")}
						onPress={() => setMenuOpen(true)}
					>
						<Ionicons name="attach" size={24} color="#909296" />
					</Pressable>
				) : null}
				<TextInput
					testID="chat-input"
					style={styles.input}
					placeholder={placeholder}
					placeholderTextColor="#909296"
					value={text}
					onChangeText={onChangeText}
					onBlur={onBlur}
					editable={!sending}
					multiline
					textAlignVertical="center"
				/>
				{canSend ? (
					<Pressable
						testID="chat-send"
						style={styles.sendButton}
						disabled={sending}
						accessibilityLabel={editing ? t("Save") : t("input.send")}
						onPress={onSend}
					>
						{sending ? (
							<ActivityIndicator color="#fff" size="small" />
						) : (
							<Ionicons
								name={editing ? "checkmark" : "send"}
								size={18}
								color="#fff"
							/>
						)}
					</Pressable>
				) : (
					<Pressable
						testID="chat-mic"
						style={[styles.sendButton, styles.micButton]}
						disabled
						accessibilityLabel={t("Record voice message")}
					>
						<Ionicons name="mic-outline" size={20} color="#909296" />
					</Pressable>
				)}
			</View>
			<AttachMenu
				visible={menuOpen}
				onClose={() => setMenuOpen(false)}
				onPick={pick}
				onPickLocation={
					onAttachLocation !== undefined ? pickLocation : undefined
				}
			/>
		</View>
	);
}

const styles = StyleSheet.create({
	root: { backgroundColor: "#1a1b1e" },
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
	bannerTitle: { color: "#74c0fc", fontSize: 12 },
	bannerSubtitle: { color: "#909296", fontSize: 12 },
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
	form: {
		flexDirection: "row",
		alignItems: "flex-end",
		gap: 8,
		paddingHorizontal: 10,
		paddingVertical: 8,
		borderTopWidth: 1,
		borderTopColor: "#2c2e33",
		backgroundColor: "#1a1b1e",
	},
	formNoBorder: { borderTopWidth: 0 },
	attachButton: {
		width: 40,
		height: 40,
		alignItems: "center",
		justifyContent: "center",
	},
	input: {
		flex: 1,
		minHeight: 40,
		maxHeight: 132,
		backgroundColor: "#25262b",
		color: "#f1f3f5",
		borderRadius: 16,
		paddingHorizontal: 14,
		paddingVertical: 9,
		fontSize: 16,
	},
	sendButton: {
		width: 40,
		height: 40,
		borderRadius: 20,
		backgroundColor: "#228be6",
		alignItems: "center",
		justifyContent: "center",
	},
	micButton: { backgroundColor: "transparent" },
	menuBackdrop: {
		flex: 1,
		backgroundColor: "rgba(0,0,0,0.35)",
		justifyContent: "flex-end",
		paddingBottom: 72,
		paddingLeft: 12,
	},
	menu: {
		backgroundColor: "#25262b",
		borderRadius: 10,
		paddingVertical: 6,
		alignSelf: "flex-start",
		minWidth: 190,
		shadowColor: "#000",
		shadowOpacity: 0.4,
		shadowRadius: 12,
		shadowOffset: { width: 0, height: 4 },
		elevation: 8,
	},
	menuItem: {
		flexDirection: "row",
		alignItems: "center",
		gap: 12,
		paddingHorizontal: 14,
		paddingVertical: 11,
	},
	menuText: { color: "#f1f3f5", fontSize: 14 },
});

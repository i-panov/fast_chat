import { Ionicons } from "@expo/vector-icons";
import type {
	Location as ApiLocation,
	FileInfo,
} from "@fastchat/shared/types/api";
import { useState } from "react";
import {
	ActivityIndicator,
	Platform,
	Pressable,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { useVoiceRecorder } from "../../app/hooks/media/useVoiceRecorder.ts";
import { useI18n } from "../../i18n/store.ts";
import { colors, fontSizes, radii, spacing } from "../../platform/theme.ts";
import {
	AttachMenu,
	type ComposerAttachmentKind,
} from "./parts/ChatComposerMenu.tsx";
import {
	type ComposerPendingFile,
	type ComposerReplyTarget,
	ComposerTop,
} from "./parts/ChatComposerTop.tsx";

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
	onAddLocalFile?: (file: {
		uri: string;
		name: string;
		mimeType: string;
	}) => void | Promise<void>;
	onOpenCamera?: () => void;
	onRecordError?: (message: string) => void;
	editingFiles?: FileInfo[];
	editingLocation?: ApiLocation | null;
	onRemoveEditingFile?: (id: string) => void;
	onRemoveEditingLocation?: () => void;
}

function formatRecordingDuration(ms: number): string {
	const seconds = Math.floor(ms / 1000);
	const minutes = Math.floor(seconds / 60);
	const rest = seconds % 60;
	return `${minutes}:${String(rest).padStart(2, "0")}`;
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
	onAddLocalFile,
	onOpenCamera,
	onRecordError,
	editingFiles,
	editingLocation,
	onRemoveEditingFile,
	onRemoveEditingLocation,
}: ChatComposerProps) {
	const { t } = useI18n();
	const [menuOpen, setMenuOpen] = useState(false);
	const [focused, setFocused] = useState(false);
	const voice = useVoiceRecorder(async (file) => {
		await onAddLocalFile?.(file);
	}, onRecordError);
	const isRecording = voice.active || voice.requesting;

	function pick(kind: ComposerAttachmentKind | "camera"): void {
		setMenuOpen(false);
		if (kind === "camera") {
			onOpenCamera?.();
			return;
		}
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
				editingFiles={editingFiles}
				editingLocation={editingLocation}
				onRemoveEditingFile={onRemoveEditingFile}
				onRemoveEditingLocation={onRemoveEditingLocation}
			/>
			{isRecording ? (
				<View style={[styles.form, hasTopBanner ? styles.formNoBorder : null]}>
					<View style={styles.recordingDot} />
					<Text testID="chat-recording-time" style={styles.recordingTime}>
						{formatRecordingDuration(voice.elapsedMs)}
					</Text>
					<View style={styles.recordingSpacer} />
					<Pressable
						testID="chat-record-cancel"
						style={styles.recordAction}
						accessibilityRole="button"
						accessibilityLabel={t("Close")}
						onPress={() => {
							void voice.stop(true);
						}}
					>
						<Text style={styles.recordActionText}>{t("Close")}</Text>
					</Pressable>
					<Pressable
						testID="chat-record-send"
						style={styles.sendButton}
						disabled={voice.requesting}
						accessibilityRole="button"
						accessibilityLabel={t("input.send")}
						onPress={() => {
							void voice.stop(false);
						}}
					>
						<Ionicons name="send" size={18} color="#fff" />
					</Pressable>
				</View>
			) : (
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
						style={[styles.input, focused ? styles.inputFocused : null]}
						placeholder={placeholder}
						placeholderTextColor={colors.muted}
						value={text}
						onChangeText={onChangeText}
						onFocus={() => setFocused(true)}
						onBlur={() => {
							setFocused(false);
							onBlur?.();
						}}
						editable={!sending}
						multiline
						submitBehavior="newline"
						blurOnSubmit={false}
						returnKeyType={Platform.OS === "android" ? "none" : "default"}
						textAlignVertical="center"
					/>
					{canSend ? (
						<Pressable
							testID="chat-send"
							style={styles.sendButton}
							disabled={sending}
							accessibilityRole="button"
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
							disabled={onAddLocalFile === undefined}
							accessibilityRole="button"
							accessibilityLabel={t("Record voice message")}
							onPress={() => {
								void voice.start();
							}}
						>
							<Ionicons name="mic-outline" size={20} color="#909296" />
						</Pressable>
					)}
				</View>
			)}
			<AttachMenu
				visible={menuOpen}
				onClose={() => setMenuOpen(false)}
				onPick={pick}
				onPickLocation={
					onAttachLocation !== undefined ? pickLocation : undefined
				}
				onOpenCamera={onOpenCamera}
			/>
		</View>
	);
}

const styles = StyleSheet.create({
	root: { backgroundColor: colors.surface },
	form: {
		flexDirection: "row",
		alignItems: "flex-end",
		gap: spacing.sm,
		paddingHorizontal: spacing.sm,
		paddingVertical: spacing.sm,
		borderTopWidth: 1,
		borderTopColor: colors.border,
		backgroundColor: colors.surface,
	},
	formNoBorder: { borderTopWidth: 0 },
	attachButton: {
		width: 44,
		height: 44,
		alignItems: "center",
		justifyContent: "center",
	},
	input: {
		flex: 1,
		minHeight: 44,
		maxHeight: 132,
		backgroundColor: colors.input,
		color: colors.textStrong,
		borderRadius: radii.lg,
		borderWidth: 1,
		borderColor: "transparent",
		paddingHorizontal: 14,
		paddingVertical: 10,
		fontSize: fontSizes.md,
	},
	inputFocused: {
		borderColor: colors.accent,
		backgroundColor: colors.surfaceRaised,
	},
	sendButton: {
		width: 44,
		height: 44,
		borderRadius: 22,
		backgroundColor: colors.accentStrong,
		alignItems: "center",
		justifyContent: "center",
	},
	micButton: { backgroundColor: colors.surfaceRaised },
	recordingDot: {
		width: 10,
		height: 10,
		borderRadius: 5,
		backgroundColor: colors.recording,
		marginHorizontal: spacing.sm,
	},
	recordingTime: {
		color: colors.textStrong,
		fontSize: fontSizes.md,
		fontWeight: "700",
		minWidth: 48,
	},
	recordingSpacer: { flex: 1 },
	recordAction: {
		paddingHorizontal: spacing.md,
		minHeight: 44,
		justifyContent: "center",
		borderRadius: radii.pill,
		backgroundColor: colors.surfaceRaised,
	},
	recordActionText: {
		color: colors.accent,
		fontSize: fontSizes.sm,
		fontWeight: "600",
	},
});

import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useI18n } from "../../i18n/store.ts";

export interface ComposerReplyTarget {
	fromNick: string;
	text: string;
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
	pendingFiles?: Array<{ id: string; originalName: string }>;
	onPickFiles?: () => void;
	onRemoveFile?: (id: string) => void;
	canSend?: boolean;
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
	return (
		<View>
			{typingText !== null && typingText !== undefined ? (
				<Text style={styles.typing}>{typingText}</Text>
			) : null}
			{editing ? (
				<View style={styles.banner}>
					<Text style={styles.bannerText} numberOfLines={1}>
						{t("Editing message")}
					</Text>
					<Pressable onPress={onCancelEdit}>
						<Text style={styles.bannerAction}>{t("Cancel")}</Text>
					</Pressable>
				</View>
			) : null}
			{replyTo !== null ? (
				<View style={styles.banner}>
					<Text style={styles.bannerText} numberOfLines={1}>
						{t("Reply to {{nick}}: {{text}}", {
							nick: replyTo.fromNick,
							text: replyTo.text,
						})}
					</Text>
					<Pressable onPress={onCancelReply}>
						<Text style={styles.bannerAction}>{t("Cancel")}</Text>
					</Pressable>
				</View>
			) : null}
			{pendingLocation !== null && pendingLocation !== undefined ? (
				<View style={styles.banner}>
					<Text style={styles.bannerText}>
						{t("Location: {{lat}}, {{lng}}", {
							lat: pendingLocation.lat.toFixed(5),
							lng: pendingLocation.lng.toFixed(5),
						})}
					</Text>
					<Pressable onPress={onClearLocation}>
						<Text style={styles.bannerAction}>{t("Cancel")}</Text>
					</Pressable>
				</View>
			) : null}
			{pendingFiles !== undefined && pendingFiles.length > 0 ? (
				<View style={styles.files}>
					{pendingFiles.map((file) => (
						<View key={file.id} style={styles.fileChip}>
							<Text style={styles.bannerText} numberOfLines={1}>
								📎 {file.originalName}
							</Text>
							<Pressable
								onPress={() => {
									onRemoveFile?.(file.id);
								}}
							>
								<Text style={styles.bannerAction}>{t("Remove")}</Text>
							</Pressable>
						</View>
					))}
				</View>
			) : null}
			<View style={styles.composer}>
				{onPickFiles !== undefined ? (
					<Pressable style={styles.attachButton} onPress={onPickFiles}>
						<Text style={styles.attachText}>📎</Text>
					</Pressable>
				) : null}
				{onAttachLocation !== undefined ? (
					<Pressable style={styles.attachButton} onPress={onAttachLocation}>
						<Text style={styles.attachText}>📍</Text>
					</Pressable>
				) : null}
				<TextInput
					testID="chat-input"
					style={styles.input}
					placeholder={placeholder}
					placeholderTextColor="#6b7280"
					value={text}
					onChangeText={onChangeText}
					onBlur={onBlur}
					editable={!sending}
					multiline
				/>
				<Pressable
					testID="chat-send"
					style={styles.sendButton}
					disabled={sending || !canSend}
					onPress={onSend}
				>
					<Text style={styles.sendText}>{sending ? "…" : t("Send")}</Text>
				</Pressable>
			</View>
		</View>
	);
}

const styles = StyleSheet.create({
	typing: {
		color: "#8f98ab",
		fontSize: 12,
		paddingHorizontal: 12,
		paddingTop: 6,
	},
	banner: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		gap: 8,
		paddingHorizontal: 12,
		paddingVertical: 6,
		backgroundColor: "#141821",
		borderTopWidth: 1,
		borderTopColor: "#222632",
	},
	bannerText: { color: "#b9c6de", fontSize: 12, flex: 1 },
	bannerAction: { color: "#7aa2ff", fontSize: 12, fontWeight: "600" },
	composer: {
		flexDirection: "row",
		alignItems: "flex-end",
		padding: 10,
		gap: 8,
		borderTopWidth: 1,
		borderTopColor: "#222632",
	},
	input: {
		flex: 1,
		maxHeight: 120,
		backgroundColor: "#1a1d24",
		color: "#f4f6fb",
		borderRadius: 12,
		paddingHorizontal: 12,
		paddingVertical: 10,
		fontSize: 15,
	},
	attachButton: {
		backgroundColor: "#1a1d24",
		borderRadius: 12,
		paddingHorizontal: 10,
		paddingVertical: 10,
	},
	attachText: { fontSize: 17 },
	files: { gap: 4, paddingHorizontal: 10, paddingTop: 6 },
	fileChip: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		gap: 8,
		backgroundColor: "#141821",
		borderRadius: 8,
		paddingHorizontal: 10,
		paddingVertical: 6,
	},
	sendButton: {
		backgroundColor: "#3b82f6",
		borderRadius: 12,
		paddingHorizontal: 14,
		paddingVertical: 11,
	},
	sendText: { color: "#fff", fontSize: 14, fontWeight: "600" },
});

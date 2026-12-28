import { isPlaintextChat } from "@fastchat/shared/chat/messageSender";
import type { Chat } from "@fastchat/shared/types/api";
import { chatTitle } from "@fastchat/shared/utils/chat";
import { useState } from "react";
import {
	ActivityIndicator,
	Alert,
	FlatList,
	Modal,
	Pressable,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { useChats } from "../../app/hooks/useLiveData.ts";
import { useI18n } from "../../i18n/store.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { colors } from "../../platform/theme.ts";

interface ForwardModalProps {
	visible: boolean;
	platform: MobilePlatform;
	userId: string;
	sourceEncrypted: boolean;
	sourceText?: string;
	onClose: () => void;
	onForward: (targetChatId: string) => Promise<boolean>;
}

export function ForwardModal({
	visible,
	platform,
	userId,
	sourceEncrypted,
	sourceText,
	onClose,
	onForward,
}: ForwardModalProps) {
	const { t } = useI18n();
	const { chats } = useChats(platform, userId);
	const [query, setQuery] = useState("");
	const [busyId, setBusyId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const trimmed = query.trim().toLowerCase();
	const visibleChats =
		trimmed === ""
			? chats
			: chats.filter((chat) =>
					chatTitle(chat, userId).toLowerCase().includes(trimmed),
				);

	async function forwardTo(chat: Chat): Promise<void> {
		if (busyId !== null) return;
		setBusyId(chat.id);
		setError(null);
		try {
			const ok = await onForward(chat.id);
			if (ok) {
				setQuery("");
				onClose();
			} else {
				setError(t("Could not forward message"));
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : t("Forward failed"));
		} finally {
			setBusyId(null);
		}
	}

	function requestForward(chat: Chat): void {
		if (busyId !== null) return;
		if (sourceEncrypted && isPlaintextChat(chat)) {
			Alert.alert(
				t("Forward from encrypted chat?"),
				t(
					"This message will be sent to an unencrypted chat, where the server can read it.",
				),
				[
					{ text: t("Cancel"), style: "cancel" },
					{
						text: t("Forward"),
						style: "destructive",
						onPress: () => {
							void forwardTo(chat);
						},
					},
				],
			);
			return;
		}
		void forwardTo(chat);
	}

	return (
		<Modal visible={visible} animationType="slide" onRequestClose={onClose}>
			<View style={styles.root}>
				<View style={styles.header}>
					<Text style={styles.title}>{t("Forward message")}</Text>
					<Pressable onPress={onClose}>
						<Text style={styles.closeText}>{t("Close")}</Text>
					</Pressable>
				</View>
				{sourceText !== undefined && sourceText !== "" ? (
					<Text style={styles.preview} numberOfLines={2}>
						{sourceText}
					</Text>
				) : null}
				<View style={styles.searchRow}>
					<TextInput
						style={styles.input}
						placeholder={t("Search chats…")}
						placeholderTextColor="#6b7280"
						value={query}
						onChangeText={setQuery}
					/>
				</View>
				{error !== null ? <Text style={styles.error}>{error}</Text> : null}
				<FlatList
					data={visibleChats}
					keyExtractor={(chat) => chat.id}
					contentContainerStyle={styles.list}
					ListEmptyComponent={
						<Text style={styles.error}>{t("No chats available")}</Text>
					}
					renderItem={({ item }) => (
						<Pressable
							style={styles.row}
							disabled={busyId !== null}
							onPress={() => {
								requestForward(item);
							}}
						>
							<Text style={styles.chatName} numberOfLines={1}>
								{chatTitle(item, userId)}
							</Text>
							{busyId === item.id ? (
								<ActivityIndicator color="#7aa2ff" />
							) : (
								<Text style={styles.action}>{t("Send")}</Text>
							)}
						</Pressable>
					)}
				/>
			</View>
		</Modal>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: "#0f1115" },
	header: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		paddingHorizontal: 14,
		paddingVertical: 14,
		borderBottomWidth: 1,
		borderBottomColor: "#222632",
	},
	title: { color: "#f4f6fb", fontSize: 18, fontWeight: "700" },
	closeText: { color: "#7aa2ff", fontSize: 15 },
	preview: {
		color: colors.muted,
		fontSize: 13,
		paddingHorizontal: 14,
		paddingTop: 10,
	},
	searchRow: { padding: 12 },
	input: {
		backgroundColor: "#1a1d24",
		color: "#f4f6fb",
		borderRadius: 12,
		paddingHorizontal: 12,
		paddingVertical: 10,
		fontSize: 15,
	},
	error: { color: "#ff8a8a", textAlign: "center", marginTop: 12 },
	list: { paddingHorizontal: 12, paddingBottom: 20, gap: 8 },
	row: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		backgroundColor: "#1a1d24",
		borderRadius: 12,
		paddingHorizontal: 14,
		paddingVertical: 12,
	},
	chatName: { color: "#f4f6fb", fontSize: 15, fontWeight: "600", flex: 1 },
	action: { color: "#9fc0ff", fontSize: 13, fontWeight: "600" },
});

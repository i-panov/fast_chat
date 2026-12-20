import { loadPinnedMessages } from "@fastchat/shared/chat/pins";
import type { Chat, Message } from "@fastchat/shared/types/api";
import { useEffect, useState } from "react";
import {
	ActivityIndicator,
	Modal,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useI18n } from "../../../i18n/store.ts";

interface PinnedMessagesModalProps {
	visible: boolean;
	onClose: () => void;
	token: string;
	chat: Chat;
	canUnpin?: boolean;
	onUnpin?: (messageId: string) => Promise<void> | void;
}

function formatWhen(iso: string): string {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function preview(message: Message, encryptedLabel: string): string {
	if (message.encrypted === true) return encryptedLabel;
	if (message.text !== "") return message.text;
	if ((message.files ?? []).length > 0) return "📎";
	if (message.location !== undefined) return "📍";
	return "—";
}

export function PinnedMessagesModal({
	visible,
	onClose,
	token,
	chat,
	canUnpin = true,
	onUnpin,
}: PinnedMessagesModalProps) {
	const { t } = useI18n();
	const [messages, setMessages] = useState<Message[]>([]);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!visible) return;
		let alive = true;
		setLoading(true);
		setError(null);
		void loadPinnedMessages(token, chat.id)
			.then((list) => {
				if (alive) setMessages(list);
			})
			.catch((err: unknown) => {
				if (!alive) return;
				setMessages([]);
				setError(err instanceof Error ? err.message : t("Request failed"));
			})
			.finally(() => {
				if (alive) setLoading(false);
			});
		return () => {
			alive = false;
		};
	}, [chat.id, t, token, visible]);

	return (
		<Modal
			visible={visible}
			transparent
			animationType="fade"
			onRequestClose={onClose}
		>
			<View style={styles.backdrop}>
				<View testID="pinned-modal" style={styles.card}>
					<View style={styles.header}>
						<Text style={styles.title}>{t("pins.title")}</Text>
						<Pressable testID="pinned-close" onPress={onClose}>
							<Text style={styles.link}>{t("Close")}</Text>
						</Pressable>
					</View>
					{loading ? (
						<ActivityIndicator color="#7aa2ff" />
					) : error !== null ? (
						<Text style={styles.error}>{error}</Text>
					) : messages.length === 0 ? (
						<Text style={styles.empty}>{t("pins.empty")}</Text>
					) : (
						<ScrollView style={styles.list}>
							{messages.map((message) => (
								<View key={message.id} style={styles.row}>
									<View style={styles.rowBody}>
										<Text style={styles.meta} numberOfLines={1}>
											{message.fromNick} · {formatWhen(message.createdAt)}
										</Text>
										<Text style={styles.preview} numberOfLines={2}>
											{preview(message, t("pins.encrypted"))}
										</Text>
									</View>
									{canUnpin ? (
										<Pressable
											testID={`pinned-unpin-${message.id}`}
											style={styles.unpin}
											onPress={() => {
												setMessages((current) =>
													current.filter((item) => item.id !== message.id),
												);
												void Promise.resolve(onUnpin?.(message.id)).catch(
													(err: unknown) =>
														setError(
															err instanceof Error
																? err.message
																: t("Request failed"),
														),
												);
											}}
										>
											<Text style={styles.unpinText}>{t("pins.unpin")}</Text>
										</Pressable>
									) : null}
								</View>
							))}
						</ScrollView>
					)}
				</View>
			</View>
		</Modal>
	);
}

const styles = StyleSheet.create({
	backdrop: {
		flex: 1,
		backgroundColor: "rgba(0,0,0,0.6)",
		justifyContent: "center",
		padding: 16,
	},
	card: {
		backgroundColor: "#1a1b1e",
		borderRadius: 12,
		padding: 14,
		gap: 10,
		maxHeight: "75%",
	},
	header: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
	},
	title: { color: "#f4f6fb", fontSize: 16, fontWeight: "700" },
	link: { color: "#7aa2ff", fontSize: 13 },
	empty: { color: "#9aa5b8", fontSize: 13, paddingVertical: 12 },
	error: { color: "#ff8a8a", fontSize: 12 },
	list: { maxHeight: 420 },
	row: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		gap: 8,
		borderWidth: 1,
		borderColor: "#2c2e33",
		borderRadius: 8,
		padding: 8,
		marginBottom: 6,
	},
	rowBody: { flexShrink: 1, minWidth: 0, gap: 2 },
	meta: { color: "#9aa5b8", fontSize: 11 },
	preview: { color: "#e7edfa", fontSize: 13 },
	unpin: {
		backgroundColor: "#25262b",
		borderRadius: 8,
		paddingHorizontal: 8,
		paddingVertical: 5,
	},
	unpinText: { color: "#ff8a8a", fontSize: 11, fontWeight: "600" },
});

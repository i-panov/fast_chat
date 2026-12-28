import { Ionicons } from "@expo/vector-icons";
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
import { colors, fontSizes, radii, spacing } from "../../../platform/theme.ts";

interface PinnedMessagesModalProps {
	visible: boolean;
	onClose: () => void;
	token: string;
	chat: Chat;
	canUnpin?: boolean;
	aliases?: Record<string, string>;
	onUnpin?: (messageId: string) => Promise<void> | void;
}

function formatWhen(iso: string): string {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function preview(
	message: Message,
	encryptedLabel: string,
	fileLabel: string,
	locationLabel: string,
): string {
	if (message.encrypted === true) return encryptedLabel;
	if (message.text !== "") return message.text;
	if ((message.files ?? []).length > 0) return fileLabel;
	if (message.location !== undefined) return locationLabel;
	return "—";
}

export function PinnedMessagesModal({
	visible,
	onClose,
	token,
	chat,
	canUnpin = true,
	aliases,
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
						<Pressable
							testID="pinned-close"
							style={styles.closeButton}
							hitSlop={8}
							accessibilityRole="button"
							accessibilityLabel={t("Close")}
							onPress={onClose}
						>
							<Ionicons name="close" size={18} color={colors.muted} />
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
											{aliases?.[message.fromId] ?? message.fromNick} ·{" "}
											{formatWhen(message.createdAt)}
										</Text>
										<Text style={styles.preview} numberOfLines={2}>
											{preview(
												message,
												t("pins.encrypted"),
												t("File"),
												t("Location"),
											)}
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
		backgroundColor: colors.overlay,
		justifyContent: "center",
		padding: spacing.lg,
	},
	card: {
		backgroundColor: colors.surface,
		borderRadius: radii.lg,
		padding: spacing.lg,
		gap: 10,
		maxHeight: "75%",
	},
	header: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
	},
	title: { color: colors.text, fontSize: fontSizes.lg, fontWeight: "700" },
	closeButton: {
		width: 32,
		height: 32,
		borderRadius: radii.pill,
		alignItems: "center",
		justifyContent: "center",
		backgroundColor: colors.surfaceRaised,
	},
	empty: { color: colors.muted, fontSize: fontSizes.sm, paddingVertical: 12 },
	error: { color: colors.dangerSoft, fontSize: fontSizes.xs },
	list: { maxHeight: 420 },
	row: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		gap: spacing.sm,
		borderBottomWidth: 1,
		borderBottomColor: colors.borderSoft,
		paddingVertical: spacing.sm,
	},
	rowBody: { flexShrink: 1, minWidth: 0, gap: 2 },
	meta: { color: colors.muted, fontSize: fontSizes.xs },
	preview: { color: colors.text, fontSize: fontSizes.sm },
	unpin: {
		backgroundColor: colors.surfaceRaised,
		borderRadius: radii.sm,
		paddingHorizontal: 8,
		paddingVertical: 5,
	},
	unpinText: { color: colors.dangerSoft, fontSize: 11, fontWeight: "600" },
});

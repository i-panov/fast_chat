import {
	adminDeleteChat,
	adminDeleteMessage,
	adminListChats,
	adminListMessages,
} from "@fastchat/shared/api";
import type { AdminChat } from "@fastchat/shared/api/admin";
import type { Message } from "@fastchat/shared/types/api";
import { useCallback, useEffect, useState } from "react";
import {
	ActivityIndicator,
	Alert,
	FlatList,
	Pressable,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { useI18n } from "../../i18n/store.ts";

// eslint-disable-next-line max-lines-per-function -- admin chat browser wires list, detail and confirmations in one screen.
export function AdminChats({ token }: { token: string }) {
	const { t } = useI18n();
	const [query, setQuery] = useState("");
	const [chats, setChats] = useState<AdminChat[]>([]);
	const [total, setTotal] = useState(0);
	const [loadingMoreChats, setLoadingMoreChats] = useState(false);
	const [selected, setSelected] = useState<AdminChat | null>(null);
	const [messages, setMessages] = useState<Message[]>([]);
	const [cursor, setCursor] = useState<string | undefined>(undefined);
	const [hasMore, setHasMore] = useState(false);
	const [loadingMore, setLoadingMore] = useState(false);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	const loadChats = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const page = await adminListChats(token, query.trim(), 0);
			setChats(page.chats);
			setTotal(page.total);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("Could not load chats"));
		} finally {
			setLoading(false);
		}
	}, [query, t, token]);

	useEffect(() => {
		const timer = setTimeout(() => {
			void loadChats();
		}, 250);
		return () => clearTimeout(timer);
	}, [loadChats]);

	async function loadMoreChats(): Promise<void> {
		if (loadingMoreChats || chats.length >= total) return;
		setLoadingMoreChats(true);
		setError(null);
		try {
			const page = await adminListChats(token, query.trim(), chats.length);
			setChats((current) => [...current, ...page.chats]);
			setTotal(page.total);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("Could not load chats"));
		} finally {
			setLoadingMoreChats(false);
		}
	}

	async function openChat(chat: AdminChat): Promise<void> {
		setSelected(chat);
		setLoading(true);
		setError(null);
		try {
			const response = await adminListMessages(token, chat.id);
			setMessages(response.messages);
			setCursor(response.nextCursor);
			setHasMore(response.hasMore);
		} catch (err) {
			setError(
				err instanceof Error ? err.message : t("Could not load messages"),
			);
			setMessages([]);
			setCursor(undefined);
			setHasMore(false);
		} finally {
			setLoading(false);
		}
	}

	async function loadMoreMessages(): Promise<void> {
		if (selected === null || cursor === undefined || loadingMore) return;
		setLoadingMore(true);
		setError(null);
		try {
			const response = await adminListMessages(token, selected.id, cursor);
			setMessages((current) => [...response.messages, ...current]);
			setCursor(response.nextCursor);
			setHasMore(response.hasMore);
		} catch (err) {
			setError(
				err instanceof Error ? err.message : t("Could not load messages"),
			);
		} finally {
			setLoadingMore(false);
		}
	}

	async function deleteChat(chat: AdminChat): Promise<void> {
		setError(null);
		try {
			await adminDeleteChat(token, chat.id);
			setChats((current) => current.filter((item) => item.id !== chat.id));
			if (selected?.id === chat.id) setSelected(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("Delete failed"));
		}
	}

	async function deleteMessage(message: Message): Promise<void> {
		if (selected === null) return;
		setError(null);
		try {
			await adminDeleteMessage(token, selected.id, message.id);
			setMessages((current) =>
				current.filter((item) => item.id !== message.id),
			);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("Delete failed"));
		}
	}

	if (selected !== null) {
		return (
			<View style={styles.root}>
				<View style={styles.rowTop}>
					<Text style={styles.title}>{selected.name || selected.id}</Text>
					<Pressable onPress={() => setSelected(null)}>
						<Text style={styles.link}>{t("Back")}</Text>
					</Pressable>
				</View>
				{loading ? <ActivityIndicator color="#7aa2ff" /> : null}
				{error !== null ? <Text style={styles.error}>{error}</Text> : null}
				<FlatList
					data={messages}
					keyExtractor={(item) => item.id}
					contentContainerStyle={styles.list}
					ListEmptyComponent={
						<Text style={styles.meta}>{t("No messages")}</Text>
					}
					ListFooterComponent={
						hasMore && !loading ? (
							<Pressable
								testID="admin-messages-more"
								style={styles.button}
								disabled={loadingMore}
								onPress={() => {
									void loadMoreMessages();
								}}
							>
								<Text style={styles.link}>
									{loadingMore ? t("Loading…") : t("Load older messages")}
								</Text>
							</Pressable>
						) : undefined
					}
					renderItem={({ item }) => (
						<View style={styles.row}>
							<Text style={styles.meta}>
								{item.fromNick} · {item.createdAt}
							</Text>
							<Text style={styles.mono} numberOfLines={3}>
								{item.encrypted === true ? `${t("[encrypted]")} ` : ""}
								{item.text}
							</Text>
							<Pressable
								style={styles.button}
								onPress={() => {
									Alert.alert(
										t("admin.deleteMessageTitle"),
										t("admin.deleteMessageConfirm"),
										[
											{ text: t("Cancel"), style: "cancel" },
											{
												text: t("admin.delete"),
												style: "destructive",
												onPress: () => {
													void deleteMessage(item);
												},
											},
										],
									);
								}}
							>
								<Text style={styles.removeText}>{t("Delete message")}</Text>
							</Pressable>
						</View>
					)}
				/>
			</View>
		);
	}

	return (
		<View style={styles.root}>
			<TextInput
				style={styles.input}
				placeholder={t("Search chats…")}
				placeholderTextColor="#6b7280"
				value={query}
				onChangeText={setQuery}
			/>
			{loading ? <ActivityIndicator color="#7aa2ff" /> : null}
			{error !== null ? <Text style={styles.error}>{error}</Text> : null}
			<FlatList
				data={chats}
				keyExtractor={(item) => item.id}
				contentContainerStyle={styles.list}
				ListFooterComponent={
					chats.length < total ? (
						<Pressable
							testID="admin-chats-more"
							style={styles.button}
							disabled={loadingMoreChats}
							onPress={() => {
								void loadMoreChats();
							}}
						>
							<Text style={styles.link}>
								{loadingMoreChats ? t("Loading…") : t("Load more")}
							</Text>
						</Pressable>
					) : undefined
				}
				renderItem={({ item }) => (
					<View style={styles.row}>
						<Pressable
							testID={`admin-chat-${item.id}`}
							onPress={() => {
								void openChat(item);
							}}
						>
							<Text style={styles.title}>
								{item.name || t("(unnamed)")} · {item.type}
							</Text>
							<Text style={styles.meta}>
								{item.id} · owner {item.ownerId}
							</Text>
						</Pressable>
						<Pressable
							style={styles.button}
							onPress={() => {
								Alert.alert(
									t("admin.deleteChatTitle"),
									t("admin.deleteChatConfirm", {
										chat: item.name || item.id,
									}),
									[
										{ text: t("Cancel"), style: "cancel" },
										{
											text: t("admin.delete"),
											style: "destructive",
											onPress: () => {
												void deleteChat(item);
											},
										},
									],
								);
							}}
						>
							<Text style={styles.removeText}>{t("Delete chat")}</Text>
						</Pressable>
					</View>
				)}
			/>
		</View>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, gap: 8, padding: 12 },
	input: {
		backgroundColor: "#1a1d24",
		color: "#f4f6fb",
		borderRadius: 10,
		paddingHorizontal: 12,
		paddingVertical: 10,
		fontSize: 14,
	},
	list: { gap: 8, paddingBottom: 20 },
	row: {
		backgroundColor: "#1a1d24",
		borderRadius: 12,
		padding: 12,
		gap: 4,
	},
	rowTop: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
	},
	title: { color: "#f4f6fb", fontSize: 14, fontWeight: "600" },
	meta: { color: "#8f98ab", fontSize: 11 },
	mono: { color: "#cdd5e4", fontSize: 12, fontFamily: "monospace" },
	link: { color: "#7aa2ff", fontSize: 14 },
	button: {
		alignSelf: "flex-start",
		backgroundColor: "#1f2430",
		borderRadius: 8,
		paddingHorizontal: 9,
		paddingVertical: 6,
		marginTop: 4,
	},
	removeText: { color: "#ff8a8a", fontSize: 12, fontWeight: "600" },
	error: { color: "#ff8a8a", fontSize: 12 },
});

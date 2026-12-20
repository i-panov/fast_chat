import { subscribeChannelByHandle } from "@fastchat/shared/api";
import type { MessageSearchResult } from "@fastchat/shared/search/localMessages";
import { searchLocalMessages } from "@fastchat/shared/search/localMessages";
import type { ChannelSearchResult } from "@fastchat/shared/types/api";
import { chatTitle } from "@fastchat/shared/utils/chat";
import { useEffect, useRef, useState } from "react";
import {
	ActivityIndicator,
	FlatList,
	Pressable,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { useChannelSearch } from "../../app/hooks/useChannelSearch.ts";
import { useI18n } from "../../i18n/store.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { ChannelResultRow, MessageResultRow } from "./SearchResultRows.tsx";

interface SearchScreenProps {
	platform: MobilePlatform;
	token: string;
	userId: string;
	onBack: () => void;
	onOpenChat: (chatId: string, messageId?: string) => void;
}

export function SearchScreen({
	platform,
	token,
	userId,
	onBack,
	onOpenChat,
}: SearchScreenProps) {
	const { t } = useI18n();
	const [mode, setMode] = useState<"messages" | "channels">("messages");
	const [query, setQuery] = useState("");
	const [results, setResults] = useState<MessageSearchResult[]>([]);
	const [status, setStatus] = useState<"idle" | "loading" | "locked" | "error">(
		"idle",
	);
	const seqRef = useRef(0);
	const channelSearch = useChannelSearch({ token, query });
	const [busyChannel, setBusyChannel] = useState<string | null>(null);
	const [channelError, setChannelError] = useState<string | null>(null);

	useEffect(() => {
		if (mode !== "messages") return;
		const seq = ++seqRef.current;
		const trimmed = query.trim();
		if (trimmed.length < 2) {
			setResults([]);
			setStatus("idle");
			return;
		}
		setStatus("loading");
		const timer = setTimeout(() => {
			void searchLocalMessages(userId, trimmed, {
				titleFor: (chat, ownerId) => chatTitle(chat, ownerId),
				isCancelled: () => seq !== seqRef.current,
			})
				.then((outcome) => {
					if (seq !== seqRef.current) return;
					if (outcome.status === "ok") {
						setResults(outcome.results);
						setStatus("idle");
					} else if (outcome.status === "locked") {
						setResults([]);
						setStatus("locked");
					} else if (outcome.status !== "cancelled") {
						setResults([]);
						setStatus("idle");
					}
				})
				.catch(() => {
					if (seq === seqRef.current) {
						setResults([]);
						setStatus("error");
					}
				});
		}, 250);
		return () => clearTimeout(timer);
	}, [mode, query, userId]);

	async function openChannel(result: ChannelSearchResult): Promise<void> {
		if (busyChannel !== null) return;
		setBusyChannel(result.chatId);
		setChannelError(null);
		try {
			const stored = await platform.storage.chats.getById(result.chatId);
			if (stored !== undefined) {
				onOpenChat(result.chatId);
				return;
			}
			const { chat } = await subscribeChannelByHandle(token, result.username);
			await platform.storage.chats.upsert(chat);
			onOpenChat(chat.id);
		} catch (err) {
			setChannelError(
				err instanceof Error ? err.message : t("Could not open channel"),
			);
		} finally {
			setBusyChannel(null);
		}
	}

	return (
		<View style={styles.root}>
			<View style={styles.header}>
				<Pressable style={styles.backButton} onPress={onBack}>
					<Text style={styles.backText}>{t("‹ Back")}</Text>
				</Pressable>
				<Text style={styles.title}>{t("Search")}</Text>
			</View>
			<View style={styles.modeRow}>
				<Pressable
					style={[styles.modeButton, mode === "messages" && styles.modeActive]}
					onPress={() => {
						setMode("messages");
						setChannelError(null);
					}}
				>
					<Text style={styles.modeText}>{t("Messages")}</Text>
				</Pressable>
				<Pressable
					style={[styles.modeButton, mode === "channels" && styles.modeActive]}
					onPress={() => {
						setMode("channels");
						setChannelError(null);
					}}
				>
					<Text style={styles.modeText}>{t("Channels")}</Text>
				</Pressable>
			</View>
			<View style={styles.searchRow}>
				<TextInput
					style={styles.input}
					placeholder={
						mode === "messages"
							? t("Search local history…")
							: t("Search public channels…")
					}
					placeholderTextColor="#6b7280"
					autoCapitalize="none"
					autoFocus
					value={query}
					onChangeText={setQuery}
				/>
			</View>
			{mode === "messages" ? (
				<>
					{status === "loading" ? (
						<ActivityIndicator style={styles.loader} color="#7aa2ff" />
					) : null}
					{status === "locked" ? (
						<Text style={styles.hint}>
							{t("Unlock local keys to search messages.")}
						</Text>
					) : null}
					{status === "error" ? (
						<Text style={styles.error}>{t("Search failed.")}</Text>
					) : null}
					<FlatList
						data={results}
						keyExtractor={(item) => `${item.chatId}:${item.message.id}`}
						contentContainerStyle={styles.list}
						ListEmptyComponent={
							status === "idle" && query.trim().length >= 2 ? (
								<Text style={styles.hint}>
									{t("Nothing found in local history.")}
								</Text>
							) : undefined
						}
						renderItem={({ item }) => (
							<MessageResultRow
								item={item}
								onPress={() => onOpenChat(item.chatId, item.message.id)}
							/>
						)}
					/>
				</>
			) : (
				<>
					{channelSearch.status === "loading" ? (
						<ActivityIndicator style={styles.loader} color="#7aa2ff" />
					) : null}
					{channelError !== null ? (
						<Text style={styles.error}>{channelError}</Text>
					) : null}
					{channelSearch.status === "error" ? (
						<Text style={styles.error}>{t("Channel search failed.")}</Text>
					) : null}
					<FlatList
						data={channelSearch.channels}
						keyExtractor={(item) => item.chatId}
						contentContainerStyle={styles.list}
						ListEmptyComponent={
							channelSearch.status === "idle" && query.trim() !== "" ? (
								<Text style={styles.hint}>{t("No channels found.")}</Text>
							) : undefined
						}
						renderItem={({ item }) => (
							<ChannelResultRow
								item={item}
								busy={busyChannel !== null}
								onPress={() => {
									void openChannel(item);
								}}
							/>
						)}
					/>
				</>
			)}
		</View>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: "#0f1115" },
	header: {
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		paddingHorizontal: 12,
		paddingVertical: 12,
		borderBottomWidth: 1,
		borderBottomColor: "#222632",
	},
	backButton: { paddingVertical: 4, paddingRight: 6 },
	backText: { color: "#7aa2ff", fontSize: 16 },
	title: { color: "#f4f6fb", fontSize: 18, fontWeight: "700" },
	modeRow: {
		flexDirection: "row",
		gap: 8,
		paddingHorizontal: 12,
		paddingTop: 12,
	},
	modeButton: {
		flex: 1,
		backgroundColor: "#1a1d24",
		borderRadius: 10,
		paddingVertical: 9,
		alignItems: "center",
	},
	modeActive: { backgroundColor: "#2b4f8b" },
	modeText: { color: "#f4f6fb", fontSize: 14, fontWeight: "600" },
	searchRow: { padding: 12 },
	input: {
		backgroundColor: "#1a1d24",
		color: "#f4f6fb",
		borderRadius: 12,
		paddingHorizontal: 12,
		paddingVertical: 10,
		fontSize: 15,
	},
	loader: { marginTop: 12 },
	hint: { color: "#8f98ab", textAlign: "center", marginTop: 20 },
	error: { color: "#ff8a8a", textAlign: "center", marginTop: 8 },
	list: { paddingHorizontal: 12, paddingBottom: 20, gap: 8 },
});

import { useEffect, useRef } from "react";
import {
	ActivityIndicator,
	FlatList,
	Pressable,
	StyleSheet,
	Text,
} from "react-native";
import type { ChatMessage } from "../../app/hooks/useLiveData.ts";
import { useI18n } from "../../i18n/store.ts";
import { MessageBubble } from "./MessageBubble.tsx";

interface ChatMessageListProps {
	messages: ChatMessage[];
	loading: boolean;
	hasMore: boolean;
	loadingOlder: boolean;
	loadOlder: () => Promise<void>;
	selectedId: string | null;
	pinnedIds: Set<string>;
	token: string;
	userId: string;
	onSelect: (id: string | null) => void;
	onToggleReaction: (message: ChatMessage, emoji: string) => void;
	onOpenThread: (message: ChatMessage) => void;
}

export function ChatMessageList({
	messages,
	loading,
	hasMore,
	loadingOlder,
	loadOlder,
	selectedId,
	pinnedIds,
	token,
	userId,
	onSelect,
	onToggleReaction,
	onOpenThread,
}: ChatMessageListProps) {
	const { t } = useI18n();
	const listRef = useRef<FlatList<ChatMessage>>(null);
	const lastCountRef = useRef(0);

	// Open at the newest message, and follow new arrivals only while the
	// user is already at the bottom (don't yank scroll while reading up).
	useEffect(() => {
		const grew = messages.length > lastCountRef.current;
		const firstLoad = lastCountRef.current === 0 && messages.length > 0;
		lastCountRef.current = messages.length;
		if (!firstLoad && !grew) return;
		const timer = setTimeout(() => {
			listRef.current?.scrollToEnd({ animated: false });
		}, 50);
		return () => clearTimeout(timer);
	}, [messages.length]);

	if (loading && messages.length === 0) {
		return <ActivityIndicator style={styles.loader} color="#7aa2ff" />;
	}
	return (
		<FlatList
			ref={listRef}
			data={messages}
			onContentSizeChange={() => {
				if (lastCountRef.current > 0) {
					listRef.current?.scrollToEnd({ animated: false });
				}
			}}
			keyExtractor={(message) => message.id}
			contentContainerStyle={styles.list}
			ListEmptyComponent={
				<Text style={styles.empty}>{t("No messages yet")}</Text>
			}
			ListHeaderComponent={
				hasMore ? (
					<Pressable
						style={styles.loadOlder}
						disabled={loadingOlder}
						onPress={() => {
							void loadOlder();
						}}
					>
						<Text style={styles.loadOlderText}>
							{loadingOlder ? t("Loading…") : t("Load older messages")}
						</Text>
					</Pressable>
				) : undefined
			}
			renderItem={({ item }) => (
				<MessageBubble
					item={item}
					own={item.fromId === userId}
					token={token}
					userId={userId}
					selected={selectedId === item.id}
					pinned={pinnedIds.has(item.id)}
					onPress={() => onSelect(selectedId === item.id ? null : item.id)}
					onToggleReaction={(emoji) => onToggleReaction(item, emoji)}
					onOpenThread={() => onOpenThread(item)}
				/>
			)}
		/>
	);
}

const styles = StyleSheet.create({
	loader: { marginTop: 30 },
	list: { padding: 12, gap: 8 },
	empty: { color: "#8f98ab", textAlign: "center", marginTop: 40 },
	loadOlder: { alignItems: "center", paddingVertical: 8 },
	loadOlderText: { color: "#7aa2ff", fontSize: 12, fontWeight: "600" },
});

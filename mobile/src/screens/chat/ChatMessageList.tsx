import { useRef } from "react";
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
	// Inverted list opens at the newest message without any scroll jump:
	// initialScrollIndex puts the first frame at the tail, and inversions
	// keep the tail pinned. No scrollToEnd on content changes — that
	// caused visible rewinding on large chats as pages arrived.

	if (loading && messages.length === 0) {
		return <ActivityIndicator style={styles.loader} color="#7aa2ff" />;
	}
	return (
		<FlatList
			ref={listRef}
			inverted
			initialScrollIndex={messages.length > 0 ? messages.length - 1 : undefined}
			data={messages}
			keyExtractor={(message) => message.id}
			contentContainerStyle={styles.list}
			ListEmptyComponent={
				<Text style={styles.empty}>{t("No messages yet")}</Text>
			}
			ListFooterComponent={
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
			onEndReached={() => {
				if (hasMore && !loadingOlder) void loadOlder();
			}}
			onEndReachedThreshold={0.1}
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

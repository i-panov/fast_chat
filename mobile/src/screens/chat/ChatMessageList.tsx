import { useMemo, useRef } from "react";
import {
	ActivityIndicator,
	FlatList,
	Pressable,
	StyleSheet,
	Text,
	View,
} from "react-native";
import type { ChatMessage } from "../../app/hooks/useLiveData.ts";
import { useI18n } from "../../i18n/store.ts";
import { MessageBubble } from "./MessageBubble.tsx";

interface ChatMessageListProps {
	chatId: string;
	messages: ChatMessage[];
	authorAvatarById?: Map<string, string | undefined>;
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
	chatId,
	messages,
	authorAvatarById,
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
	// Inverted list renders index 0 at the bottom, so feed it newest first;
	// the hook keeps messages in chronological ascending order.
	const ordered = useMemo(() => [...messages].reverse(), [messages]);
	// Inverted list opens at the newest message without any scroll jump
	// and keeps the tail pinned as pages arrive — no scrollToEnd on
	// content changes (that caused visible rewinding on large chats). Do
	// NOT add initialScrollIndex here: without getItemLayout /
	// onScrollToIndexFailed it crashes on open.

	// The list stays mounted while the first window loads so the header
	// and composer keep their geometry; the spinner is an overlay in the
	// middle of the message area, not a replacement that collapses layout.
	return (
		<View style={styles.wrap}>
			{loading && messages.length === 0 ? (
				<View style={styles.loaderOverlay} pointerEvents="none">
					<ActivityIndicator color="#7aa2ff" size="large" />
				</View>
			) : null}
			<FlatList
				ref={listRef}
				inverted
				data={ordered}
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
						chatId={chatId}
						userId={userId}
						selected={selectedId === item.id}
						pinned={pinnedIds.has(item.id)}
						authorAvatarUrl={authorAvatarById?.get(item.fromId)}
						onPress={() => onSelect(selectedId === item.id ? null : item.id)}
						onToggleReaction={(emoji) => onToggleReaction(item, emoji)}
						onOpenThread={() => onOpenThread(item)}
					/>
				)}
			/>
		</View>
	);
}

const styles = StyleSheet.create({
	wrap: { flex: 1 },
	loaderOverlay: {
		position: "absolute",
		top: 0,
		left: 0,
		right: 0,
		bottom: 0,
		alignItems: "center",
		justifyContent: "center",
		zIndex: 1,
	},
	list: { padding: 12, gap: 8 },
	empty: { color: "#8f98ab", textAlign: "center", marginTop: 40 },
	loadOlder: { alignItems: "center", paddingVertical: 8 },
	loadOlderText: { color: "#7aa2ff", fontSize: 12, fontWeight: "600" },
});

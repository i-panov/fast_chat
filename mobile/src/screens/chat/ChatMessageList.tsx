import { Ionicons } from "@expo/vector-icons";
import { formatTime } from "@fastchat/shared/utils/chat";
import { collectIdentityChangeEvents } from "@fastchat/shared/utils/identityTimeline";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	ActivityIndicator,
	FlatList,
	type NativeScrollEvent,
	type NativeSyntheticEvent,
	Pressable,
	StyleSheet,
	Text,
	View,
} from "react-native";
import type { ChatMessage } from "../../app/hooks/useLiveData.ts";
import { ErrorBoundary } from "../../components/ErrorBoundary.tsx";
import { useI18n } from "../../i18n/store.ts";
import { colors, radii, spacing } from "../../platform/theme.ts";
import { MessageBubble } from "./MessageBubble.tsx";
import {
	buildDatedTimeline,
	ChatDateSeparator,
	type ChatTimelineItem,
	SCROLL_TO_LATEST_THRESHOLD,
	ScrollToLatestButton,
} from "./parts/ChatTimeline.tsx";
import { GroupCallCard } from "./parts/GroupCallCard.tsx";
import {
	collectIdentityChanges,
	IdentityChangeBanner,
	IdentityChangeNotice,
} from "./parts/IdentityChange.tsx";

interface ChatMessageListProps {
	chatId: string;
	messages: ChatMessage[];
	authorAvatarById?: Map<string, string | undefined>;
	contactAliases?: Record<string, string>;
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
	onJoinGroupCall?: () => void;
	canJoinGroupCall?: boolean;
	threadsByParent?: Map<
		string,
		{ id: string; parentMessageId: string; messageCount: number }
	>;
	focusMessageId?: string | null;
	onFocusConsumed?: () => void;
	selectionMode?: boolean;
	selectedIds?: Set<string>;
	onToggleSelect?: (message: ChatMessage) => void;
	suppressInlineKeyboardId?: string | null;
}

// eslint-disable-next-line max-lines-per-function -- screen composes multiple sections and callbacks.
export function ChatMessageList({
	chatId,
	messages,
	authorAvatarById,
	contactAliases,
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
	onJoinGroupCall,
	canJoinGroupCall = true,
	threadsByParent,
	focusMessageId = null,
	onFocusConsumed,
	selectionMode = false,
	selectedIds,
	onToggleSelect,
	suppressInlineKeyboardId = null,
}: ChatMessageListProps) {
	const { t, locale } = useI18n();
	const listRef = useRef<FlatList<ChatTimelineItem<ChatMessage>>>(null);
	const [highlightId, setHighlightId] = useState<string | null>(null);
	const [showScrollToLatest, setShowScrollToLatest] = useState(false);
	const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	// Inverted list renders index 0 at the bottom, so feed it newest first
	// with a date separator before the first message of every day.
	const timeline = useMemo(
		() => buildDatedTimeline(messages, locale),
		[messages, locale],
	);
	const identityEvents = useMemo(
		() => collectIdentityChangeEvents(messages),
		[messages],
	);
	const identityChanges = useMemo(
		() => collectIdentityChanges(messages),
		[messages],
	);
	const handleScroll = useCallback(
		(event: NativeSyntheticEvent<NativeScrollEvent>) => {
			const away =
				event.nativeEvent.contentOffset.y > SCROLL_TO_LATEST_THRESHOLD;
			setShowScrollToLatest((previous) =>
				previous === away ? previous : away,
			);
		},
		[],
	);
	const scrollToLatest = useCallback(() => {
		listRef.current?.scrollToOffset({ offset: 0, animated: true });
		setShowScrollToLatest(false);
	}, []);
	useEffect(() => {
		if (focusMessageId === null) return;
		const index = timeline.findIndex(
			(entry) =>
				entry.kind === "message" && entry.message.id === focusMessageId,
		);
		if (index === -1) return;
		const timer = setTimeout(() => {
			listRef.current?.scrollToIndex({
				index,
				animated: true,
				viewPosition: 0.5,
			});
			setHighlightId(focusMessageId);
			onFocusConsumed?.();
			if (highlightTimerRef.current !== null) {
				clearTimeout(highlightTimerRef.current);
			}
			highlightTimerRef.current = setTimeout(() => setHighlightId(null), 2500);
		}, 60);
		return () => clearTimeout(timer);
	}, [focusMessageId, onFocusConsumed, timeline]);

	useEffect(() => {
		return () => {
			if (highlightTimerRef.current !== null) {
				clearTimeout(highlightTimerRef.current);
			}
		};
	}, []);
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
			<IdentityChangeBanner changes={identityChanges} />
			{loading && messages.length === 0 ? (
				<View style={styles.loaderOverlay} pointerEvents="none">
					<ActivityIndicator color="#7aa2ff" size="large" />
				</View>
			) : null}
			<FlatList
				ref={listRef}
				testID="chat-message-list"
				inverted
				nestedScrollEnabled
				data={timeline}
				keyExtractor={(entry) => entry.key}
				contentContainerStyle={styles.list}
				ListEmptyComponent={
					<View style={styles.emptyState}>
						<View style={styles.emptyIcon}>
							<Ionicons
								name="chatbubbles-outline"
								size={22}
								color={colors.accent}
							/>
						</View>
						<Text style={styles.empty}>{t("No messages yet")}</Text>
					</View>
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
				onScroll={handleScroll}
				scrollEventThrottle={16}
				onScrollToIndexFailed={(info) => {
					setTimeout(() => {
						listRef.current?.scrollToIndex({
							index: info.index,
							animated: true,
							viewPosition: 0.5,
						});
					}, 150);
				}}
				renderItem={({ item: entry }) => {
					if (entry.kind === "separator") {
						return <ChatDateSeparator label={entry.label} />;
					}
					const item = entry.message;
					if (item.kind === "group_call" && item.groupCall !== undefined) {
						return (
							<GroupCallCard
								call={item.groupCall}
								starterNick={contactAliases?.[item.fromId] ?? item.fromNick}
								canJoin={canJoinGroupCall}
								onJoin={onJoinGroupCall}
							/>
						);
					}
					const change = identityEvents.get(item.id);
					return (
						<View>
							{change !== undefined ? (
								<IdentityChangeNotice
									nick={change.nick}
									time={formatTime(change.createdAt)}
								/>
							) : null}
							<ErrorBoundary variant="inline" resetKey={item.id}>
								<MessageBubble
									item={item}
									own={item.fromId === userId}
									token={token}
									chatId={chatId}
									userId={userId}
									selected={
										selectionMode
											? (selectedIds?.has(item.id) ?? false)
											: selectedId === item.id
									}
									selectionMode={selectionMode}
									pinned={pinnedIds.has(item.id)}
									focused={highlightId === item.id}
									authorAvatarUrl={authorAvatarById?.get(item.fromId)}
									contactAliases={contactAliases}
									hideInlineKeyboard={item.id === suppressInlineKeyboardId}
									onPress={() => {
										if (selectionMode) onToggleSelect?.(item);
										else onSelect(selectedId === item.id ? null : item.id);
									}}
									onToggleReaction={(emoji) => onToggleReaction(item, emoji)}
									threadId={threadsByParent?.get(item.id)?.id}
									threadMessageCount={
										threadsByParent?.get(item.id)?.messageCount
									}
									onOpenThread={() => onOpenThread(item)}
								/>
							</ErrorBoundary>
						</View>
					);
				}}
			/>
			<ScrollToLatestButton
				visible={showScrollToLatest}
				onPress={scrollToLatest}
				label={t("chat.scrollToLatest")}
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
	emptyState: {
		alignItems: "center",
		justifyContent: "center",
		paddingTop: 48,
		gap: spacing.sm,
	},
	emptyIcon: {
		width: 48,
		height: 48,
		borderRadius: radii.lg,
		backgroundColor: colors.surfaceRaised,
		alignItems: "center",
		justifyContent: "center",
	},
	empty: { color: colors.muted, textAlign: "center" },
	loadOlder: { alignItems: "center", paddingVertical: 8 },
	loadOlderText: { color: "#7aa2ff", fontSize: 12, fontWeight: "600" },
});

import { formatTime } from "@fastchat/shared/utils/chat";
import { useCallback, useMemo, useRef, useState } from "react";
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
import { useChatComposerState } from "../../app/hooks/useChatComposerState.ts";
import type { ChatMessage } from "../../app/hooks/useLiveData.ts";
import { useMobileMessageActions } from "../../app/hooks/useMobileMessageActions.ts";
import {
	useMarkLoadedAsRead,
	useMobileReadStatuses,
} from "../../app/hooks/useMobileReadStatuses.ts";
import { useThreadMessages } from "../../app/hooks/useThreadMessages.ts";
import { useI18n } from "../../i18n/store.ts";
import { conversationDraftKey } from "../../platform/chatDrafts.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { KeyboardScreen } from "../common/KeyboardScreen.tsx";
import { ChatComposer } from "./ChatComposer.tsx";
import { ForwardModal } from "./ForwardModal.tsx";
import { LocationModal } from "./LocationModal.tsx";
import { MessageBubble } from "./MessageBubble.tsx";
import { CameraCaptureModal } from "./media/CameraCaptureModal.tsx";
import {
	buildDatedTimeline,
	ChatDateSeparator,
	type ChatTimelineItem,
	SCROLL_TO_LATEST_THRESHOLD,
	ScrollToLatestButton,
} from "./parts/ChatTimeline.tsx";
import {
	collectIdentityChanges,
	IdentityChangeBanner,
} from "./parts/IdentityChange.tsx";
import { SelectedMessageActions } from "./SelectedMessageActions.tsx";

interface ThreadScreenProps {
	platform: MobilePlatform;
	chatId: string;
	threadId: string;
	parent: ChatMessage;
	token: string;
	userId: string;
	userNick: string;
	onBack: () => void;
}

// eslint-disable-next-line max-lines-per-function -- screen composes header, parent, timeline and composer.
export function ThreadScreen({
	platform,
	chatId,
	threadId,
	parent,
	token,
	userId,
	userNick,
	onBack,
}: ThreadScreenProps) {
	const { t, locale } = useI18n();
	const { messages, loading, hasMore, loadingOlder, loadOlder } =
		useThreadMessages({
			platform,
			token,
			chatId,
			threadId,
			userId,
		});
	const actions = useMobileMessageActions({
		platform,
		token,
		userId,
		userNick,
		chatId,
		threadId,
	});
	const { markVisibleAsRead } = useMobileReadStatuses({
		token,
		chatId,
		userId,
		isInThread: true,
	});
	useMarkLoadedAsRead(messages, userId, markVisibleAsRead);
	const composer = useChatComposerState({
		platform,
		actions,
		chatId,
		draftKey: conversationDraftKey(userId, chatId, threadId),
	});
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [cameraOpen, setCameraOpen] = useState(false);
	const [locationOpen, setLocationOpen] = useState(false);
	const [showScrollToLatest, setShowScrollToLatest] = useState(false);
	const identityChanges = useMemo(
		() => collectIdentityChanges(messages),
		[messages],
	);
	const listRef = useRef<FlatList<ChatTimelineItem<ChatMessage>>>(null);
	const timeline = useMemo(
		() => buildDatedTimeline(messages, locale),
		[messages, locale],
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
	const selectedMessage =
		selectedId === null
			? null
			: (messages.find((message) => message.id === selectedId) ?? null);

	return (
		<KeyboardScreen>
			<View style={styles.header}>
				<Pressable style={styles.backButton} onPress={onBack}>
					<Text style={styles.backText}>{t("‹ Chat")}</Text>
				</Pressable>
				<Text style={styles.title}>{t("Thread")}</Text>
			</View>
			<View style={styles.parent}>
				<Text style={styles.author}>{parent.fromNick}</Text>
				<Text style={styles.parentText}>
					{parent.undecryptable === true
						? t("[encrypted message]")
						: parent.text}
				</Text>
				<Text style={styles.time}>{formatTime(parent.createdAt)}</Text>
			</View>
			<IdentityChangeBanner changes={identityChanges} />
			<View style={styles.listWrap}>
				{loading && messages.length === 0 ? (
					<ActivityIndicator style={styles.loader} color="#7aa2ff" />
				) : (
					<FlatList
						ref={listRef}
						testID="thread-message-list"
						inverted
						data={timeline}
						keyExtractor={(entry) => entry.key}
						contentContainerStyle={styles.list}
						ListEmptyComponent={
							<Text style={styles.empty}>{t("No replies yet")}</Text>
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
										{loadingOlder ? t("Loading…") : t("Load older replies")}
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
						renderItem={({ item: entry }) => {
							if (entry.kind === "separator") {
								return <ChatDateSeparator label={entry.label} />;
							}
							const item = entry.message;
							return (
								<MessageBubble
									item={item}
									own={item.fromId === userId}
									token={token}
									chatId={chatId}
									userId={userId}
									selected={selectedId === item.id}
									pinned={false}
									onPress={() =>
										setSelectedId((current) =>
											current === item.id ? null : item.id,
										)
									}
									onToggleReaction={(emoji) => {
										void actions.toggleReaction(item, emoji);
									}}
								/>
							);
						}}
					/>
				)}
				<ScrollToLatestButton
					visible={showScrollToLatest && messages.length > 0}
					onPress={scrollToLatest}
					label={t("chat.scrollToLatest")}
				/>
			</View>
			<SelectedMessageActions
				message={selectedMessage}
				userId={userId}
				token={token}
				composer={composer}
				actions={actions}
				onClose={() => setSelectedId(null)}
			/>
			{composer.error !== null ? (
				<Text style={styles.error}>{composer.error}</Text>
			) : null}
			<ChatComposer
				text={composer.text}
				onChangeText={composer.handleTextChange}
				onSend={() => {
					void composer.send();
				}}
				sending={composer.sending}
				placeholder={t("Reply")}
				editing={composer.editing !== null}
				onCancelEdit={composer.cancelEdit}
				replyTo={composer.replyTo}
				onCancelReply={composer.cancelReply}
				onAttachLocation={() => setLocationOpen(true)}
				pendingLocation={composer.pendingLocation}
				onClearLocation={() => composer.setPendingLocation(null)}
				pendingFiles={composer.pendingFiles}
				onPickFiles={(kind) => {
					void composer.pickFiles(kind);
				}}
				onRemoveFile={composer.removePendingFile}
				onAddLocalFile={(file) => composer.addLocalFiles([file])}
				onOpenCamera={() => setCameraOpen(true)}
				onRecordError={composer.setError}
				editingFiles={composer.editingFiles}
				editingLocation={composer.editingLocation}
				onRemoveEditingFile={composer.removeEditingFile}
				onRemoveEditingLocation={composer.removeEditingLocation}
				canSend={composer.canSend}
			/>
			<CameraCaptureModal
				visible={cameraOpen}
				onClose={() => setCameraOpen(false)}
				onCapture={(media) => composer.addLocalFiles([media])}
			/>
			<LocationModal
				visible={locationOpen}
				onClose={() => setLocationOpen(false)}
				onPick={(location) => composer.setPendingLocation(location)}
			/>
			<ForwardModal
				visible={composer.forwarding !== null}
				platform={platform}
				userId={userId}
				sourceEncrypted={composer.forwarding?.encrypted === true}
				sourceText={composer.forwarding?.text}
				onClose={() => composer.setForwarding(null)}
				onForward={async (targetChatId) => {
					const target = composer.forwarding;
					if (target === null) return false;
					return actions.forward(target, targetChatId);
				}}
			/>
		</KeyboardScreen>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: "#0f1115" },
	header: {
		flexDirection: "row",
		alignItems: "center",
		paddingHorizontal: 12,
		paddingVertical: 12,
		borderBottomWidth: 1,
		borderBottomColor: "#222632",
		gap: 8,
	},
	backButton: { paddingVertical: 4, paddingRight: 6 },
	backText: { color: "#7aa2ff", fontSize: 16 },
	title: { color: "#f4f6fb", fontSize: 18, fontWeight: "700" },
	parent: {
		margin: 12,
		padding: 12,
		borderRadius: 12,
		backgroundColor: "#141821",
		borderLeftWidth: 3,
		borderLeftColor: "#3b82f6",
		gap: 4,
	},
	author: { color: "#9fc0ff", fontSize: 12, fontWeight: "600" },
	parentText: { color: "#d6dce8", fontSize: 14 },
	listWrap: { flex: 1 },
	loader: { marginTop: 30 },
	list: { paddingHorizontal: 12, paddingBottom: 12, gap: 8 },
	empty: { color: "#8f98ab", textAlign: "center", marginTop: 30 },
	loadOlder: { alignItems: "center", paddingVertical: 8 },
	loadOlderText: { color: "#7aa2ff", fontSize: 12, fontWeight: "600" },
	time: { color: "#9aa5b8", fontSize: 10, alignSelf: "flex-end" },
	error: { color: "#ff8a8a", fontSize: 12, paddingHorizontal: 12 },
});

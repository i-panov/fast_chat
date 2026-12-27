import { ActionIcon, Group, Paper, Stack, Text } from "@mantine/core";
import { ArrowLeft } from "lucide-react";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useChatContext } from "../../context/ChatContext.tsx";
import { useAuthorNames } from "./bubble/MessageAuthor.tsx";
import { resolveAuthorName } from "./bubble/MessageReplyPreview.tsx";
import {
	collectIdentityChanges,
	IdentityChangeBanner,
} from "./IdentityChangeBanner.tsx";
import { InputBar } from "./InputBar.tsx";
import { MessageList } from "./MessageList.tsx";

export function ThreadView() {
	const { t } = useTranslation();
	const {
		activeThread,
		activeThreadMessages,
		activeMessages,
		activeChat,
		user,
		activeAccount,
		handleCloseThread,
		inputText,
		setInputText,
		handleSendThreadMessage,
		handleStartEdit,
		handleCancelEdit,
		handleReply,
		config,
		editingMessage,
		threadHasMore,
		threadIsLoadingMore,
		loadMoreThreadMessages,
		handleRetryThreadMessage,
		activeThreadId,
		activeChatId,
		handleDeleteThreadMessage,
		handleCancelSendMessage,
		replyToMessage,
		cancelReply,
		pendingFiles,
		handleAttachFiles,
		handleRemoveFile,
		pendingLocation,
		openLocationPicker,
		clearPendingLocation,
		handleRemoveExistingFile,
		handleRemoveExistingLocation,
	} = useChatContext();

	const identityChanges = useMemo(
		() => collectIdentityChanges(activeThreadMessages),
		[activeThreadMessages],
	);

	const handleDelete = useCallback(
		(_chatId: string, messageId: string) => {
			if (activeThreadId !== null) {
				handleDeleteThreadMessage(activeThreadId, messageId);
			}
		},
		[activeThreadId, handleDeleteThreadMessage],
	);

	const handleCancel = useCallback(
		(_chatId: string, messageId: string) => {
			if (activeThreadId !== null) {
				void handleCancelSendMessage(
					activeChatId ?? "",
					messageId,
					activeThreadId,
				);
			}
		},
		[activeThreadId, activeChatId, handleCancelSendMessage],
	);

	const handleRetry = useCallback(
		async (_chatId: string, messageId: string) => {
			if (activeThread !== null) {
				await handleRetryThreadMessage(activeThread.id, messageId);
			}
		},
		[handleRetryThreadMessage, activeThread],
	);

	// Memoized by content: the chat list rebuilds the members array on every
	// notification, and a new map would re-render every memoized entry.
	const authorNames = useAuthorNames(activeChat?.members);

	if (activeThread === null) return null;

	// Anonymous E2EE channels keep the author sealed to admins. The server
	// field parentMessageFrom must never be rendered there: an admin gets the
	// author from the locally decrypted parent (channelAuthorId), a subscriber
	// sees the channel name instead.
	const anonymousChannel =
		activeChat?.type === "channel" && activeChat.encryptionMode === "e2ee";
	const parentMessage = activeMessages.find(
		(message) => message.id === activeThread.parentMessageId,
	);
	const parentAuthorId = parentMessage?.channelAuthorId;
	const parentAuthorNick =
		parentAuthorId === undefined
			? undefined
			: (() => {
					const member = activeChat?.members.find(
						(m) => m.id === parentAuthorId,
					);
					return member?.displayName ?? member?.nick ?? parentAuthorId;
				})();
	const parentAuthorLabel = anonymousChannel
		? (parentAuthorNick ?? activeChat?.name ?? t("chat.channelFallback"))
		: activeThread.parentMessageFrom;

	return (
		<Stack h="100%" gap={0} style={{ minHeight: 0, overflow: "hidden" }}>
			<Paper
				component="header"
				style={{
					padding: "12px 16px",
					borderRadius: 0,
					background: "var(--mantine-color-dark-8)",
					borderBottom: "1px solid var(--mantine-color-dark-4)",
				}}
			>
				<Group gap={8}>
					<ActionIcon variant="subtle" color="gray" onClick={handleCloseThread}>
						<ArrowLeft size={18} />
					</ActionIcon>
					<Text fw={600}>{t("message.thread")}</Text>
				</Group>
			</Paper>
			<Paper
				style={{
					padding: "8px 16px",
					borderRadius: 0,
					background: "var(--mantine-color-dark-7)",
					borderBottom: "1px solid var(--mantine-color-dark-4)",
				}}
			>
				<Text size="xs" c="dimmed">
					{parentAuthorLabel}
				</Text>
				<Text
					size="sm"
					style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}
				>
					{activeThread.parentMessageText}
				</Text>
			</Paper>
			<IdentityChangeBanner changes={identityChanges} />
			<MessageList
				messages={activeThreadMessages}
				userId={user?.id ?? ""}
				chatId={activeChatId}
				token={activeAccount?.token}
				onDelete={handleDelete}
				onStartEdit={handleStartEdit}
				onReply={handleReply}
				editTTL={config?.messageEditTTL ?? 0}
				deleteTTL={config?.messageDeleteTTL ?? 0}
				hasMore={threadHasMore}
				isLoadingMore={threadIsLoadingMore}
				onLoadMore={() => {
					void loadMoreThreadMessages();
				}}
				isInThread
				threadId={activeThreadId ?? undefined}
				showAuthorForGroup={activeChat?.type === "group"}
				authorNames={authorNames}
				onRetry={handleRetry}
				onCancelSend={handleCancel}
			/>
			<InputBar
				text={inputText}
				onTextChange={setInputText}
				onSubmit={(e) => {
					void handleSendThreadMessage(e);
				}}
				editing={editingMessage !== null}
				onCancelEdit={handleCancelEdit}
				replyToNick={resolveAuthorName(replyToMessage?.fromNick, authorNames)}
				replyToText={replyToMessage?.text}
				replyToFiles={replyToMessage?.files}
				onCancelReply={cancelReply}
				pendingFiles={pendingFiles}
				onAttachFiles={handleAttachFiles}
				onRemoveFile={handleRemoveFile}
				existingFiles={editingMessage?.files}
				onRemoveExistingFile={handleRemoveExistingFile}
				pendingLocation={pendingLocation}
				onOpenLocationPicker={openLocationPicker}
				onRemovePendingLocation={clearPendingLocation}
				existingLocation={editingMessage?.location ?? null}
				onRemoveExistingLocation={handleRemoveExistingLocation}
			/>
		</Stack>
	);
}

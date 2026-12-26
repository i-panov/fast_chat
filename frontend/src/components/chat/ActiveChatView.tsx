import { activeInlineKeyboard } from "@fastchat/shared/utils/inlineKeyboard";
import {
	ActionIcon,
	Alert,
	Button,
	Group,
	Modal,
	Paper,
	Stack,
	Text,
} from "@mantine/core";
import { Pin, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { blockUser } from "../../api.ts";
import { toUiPhase } from "../../calls/callUi.ts";
import { groupCallAvailability } from "../../calls/groupCallAvailability.ts";
import { MessageSelectionProvider } from "../../context/MessageSelectionContext.tsx";
import { useActiveChatViewState } from "../../hooks/useChatPageState.ts";
import { useContactAliases } from "../../hooks/useContactAliases.ts";
import type { ChatPageState } from "../../types/chat.ts";
import type { UseGroupCallResult } from "../../types/groupCall.ts";
import { emitNotification } from "../../utils/notify.ts";
import { PANEL_BACKGROUND, PANEL_BORDER } from "../call/callPanelStyles.ts";
import { InlineKeyboard } from "./bubble/InlineKeyboard.tsx";
import { buildAuthorNames } from "./bubble/MessageAuthor.tsx";
import { ChatHeaderSlot } from "./ChatHeaderSlot.tsx";
import { ChatInfoModal } from "./ChatInfoModal.tsx";
import { ChatInputBar } from "./ChatInputBar.tsx";
import { ForwardModal } from "./ForwardModal.tsx";
import { GroupCallBanner } from "./GroupCallBanner.tsx";
import {
	collectIdentityChanges,
	IdentityChangeBanner,
} from "./IdentityChangeBanner.tsx";
import { MessageList } from "./MessageList.tsx";
import { PinnedMessagesModal } from "./PinnedMessagesModal.tsx";

// groupCallInProgress tells whether this device is already in the call, so
// the in-chat banner must not replace a working call with an alert.
function groupCallInProgress(phase: UseGroupCallResult["phase"]): boolean {
	const ui = toUiPhase(phase);
	return ui === "active" || ui === "joining";
}

// eslint-disable-next-line max-lines-per-function, complexity -- the chat view composes header, messages, selection and pin/forward dialogs.
export function ActiveChatView({
	s,
	userId,
	onBack,
	scrollToMessageId,
	scrollToMessageNonce,
	groupCallMinimized,
	onRestoreGroupCall,
	groupCallsSupported,
	groupCallsEnabled,
	onRequestGroupJoin,
	onRequestDirectCall,
}: {
	s: ChatPageState;
	userId: string;
	onBack?: () => void;
	scrollToMessageId?: string | null;
	scrollToMessageNonce?: number;
	groupCallMinimized: boolean;
	onRestoreGroupCall: () => void;
	groupCallsSupported: boolean;
	groupCallsEnabled: boolean;
	onRequestGroupJoin: () => void;
	onRequestDirectCall: (chatId: string) => void;
}) {
	const { t } = useTranslation();
	const [infoOpen, setInfoOpen] = useState(false);
	// In a channel the author is an admin-only fact (variant A: the UI hides
	// it from subscribers; the payload still carries it, see the wiki page
	// mod-channels-deferred-anonymity). So the author line shows for groups
	// and for channel admins, never for subscribers.
	const isChannel = s.activeChat?.type === "channel";
	const isAdmin =
		s.activeChat?.myRole === "owner" || s.activeChat?.myRole === "admin";
	const showAuthorForChannelOrGroup =
		s.activeChat?.type === "group" || (isChannel && isAdmin);
	// Display names come from the chat members, so a renamed member is
	// labelled with the current profile name instead of the nick captured
	// in the message when it was sent. The map is memoized by its content:
	// the chat list hands out a new members array on every notification.
	const { aliases } = useContactAliases(s.activeAccount?.token);
	const {
		chat,
		token,
		pinsOpen,
		setPinsOpen,
		pins,
		pinsLoading,
		forwarding,
		setForwarding,
		selectionMode,
		setSelectionMode,
		selected,
		selection,
		togglePin,
		openPins,
		deleteSelected,
		confirmBulkDelete,
		setConfirmBulkDelete,
		bulkDeleting,
		bulkError,
		setBulkError,
		clearSelection,
	} = useActiveChatViewState(s);
	const groupCallStatus = groupCallAvailability(chat, groupCallsEnabled);
	const pinnedIds = new Set(chat?.pinnedMessageIds ?? []);
	const canPin =
		chat !== undefined &&
		(chat.type === "group"
			? chat.ownerId === userId
			: chat.type === "channel"
				? chat.myRole === "owner" || chat.myRole === "admin"
				: true);
	const authorNames = useMemo(() => {
		const names = buildAuthorNames(s.activeChat?.members);
		for (const [id, alias] of Object.entries(aliases)) {
			if (alias === "") continue;
			names[id] = alias;
			const member = s.activeChat?.members.find((m) => m.id === id);
			if (member?.username !== undefined) names[member.username] = alias;
		}
		return names;
	}, [s.activeChat?.members, aliases]);
	const identityChanges = useMemo(
		() => collectIdentityChanges(s.activeMessages),
		[s.activeMessages],
	);
	const activeKeyboard = useMemo(
		() => activeInlineKeyboard(s.activeMessages),
		[s.activeMessages],
	);

	return (
		<>
			{selectionMode ? (
				<Paper
					component="header"
					style={{
						borderRadius: 0,
						background: PANEL_BACKGROUND,
						borderBottom: PANEL_BORDER,
					}}
				>
					<Group justify="space-between" px="md" py="xs" wrap="nowrap">
						<Group gap="xs" wrap="nowrap">
							<ActionIcon
								variant="subtle"
								color="gray"
								size="lg"
								onClick={clearSelection}
								aria-label={t("message.cancelSelection")}
							>
								<X size={18} />
							</ActionIcon>
							<Text fw={600} truncate>
								{t("message.selectedCount", { count: selected.size })}
							</Text>
						</Group>
						<Button
							color="red"
							size="xs"
							leftSection={<Trash2 size={14} />}
							disabled={selected.size === 0}
							onClick={() => {
								setBulkError(null);
								setConfirmBulkDelete(true);
							}}
						>
							{t("message.deleteSelected")}
						</Button>
					</Group>
				</Paper>
			) : (
				<ChatHeaderSlot
					s={s}
					userId={userId}
					onBack={onBack}
					groupCallsSupported={groupCallsSupported}
					onRequestDirectCall={onRequestDirectCall}
					onRequestGroupJoin={onRequestGroupJoin}
					onOpenInfo={() => setInfoOpen(true)}
					onStartSelection={() => setSelectionMode(true)}
					pinnedButton={
						canPin ? (
							<ActionIcon
								variant="subtle"
								color="gray"
								size="lg"
								onClick={openPins}
								aria-label={t("pins.open")}
							>
								<Pin size={18} />
								{pinnedIds.size > 0 && (
									<Text size="xs" style={{ marginLeft: 2 }}>
										{pinnedIds.size}
									</Text>
								)}
							</ActionIcon>
						) : undefined
					}
				/>
			)}
			<IdentityChangeBanner changes={identityChanges} hidden={selectionMode} />
			<MessageSelectionProvider value={selection}>
				<MessageList
					key={s.activeChatId ?? "none"}
					messages={s.activeMessages}
					userId={userId}
					chatId={s.activeChatId}
					token={s.activeAccount?.token}
					onDelete={s.handleDeleteMessage}
					onStartEdit={s.handleStartEdit}
					onReply={s.handleReply}
					groupCallsSupported={groupCallsSupported && groupCallStatus.available}
					onJoinGroupCall={onRequestGroupJoin}
					scrollToMessageId={scrollToMessageId}
					scrollToMessageNonce={scrollToMessageNonce}
					editTTL={s.config?.messageEditTTL ?? 0}
					deleteTTL={s.config?.messageDeleteTTL ?? 0}
					hasMore={s.hasMore}
					isLoadingMore={s.isLoadingMore}
					onLoadMore={
						s.activeChatId === null
							? undefined
							: () => {
									void s.loadMoreMessages(s.activeChatId);
								}
					}
					onCreateThread={(chatId, messageId) => {
						void s.handleCreateThread(chatId, messageId);
					}}
					onOpenThread={(threadId) => {
						void s.handleOpenThread(threadId);
					}}
					messageToThread={s.messageToThread}
					threads={s.threads}
					onRetry={(chatId, messageId) => {
						void s.handleRetryMessage(chatId, messageId);
					}}
					onCancelSend={(chatId, messageId) => {
						void s.handleCancelSendMessage(chatId, messageId);
					}}
					onPin={
						canPin
							? (chatId, messageId) => {
									void togglePin(chatId, messageId);
								}
							: undefined
					}
					onBlock={(fromId) => {
						if (token !== undefined) void blockUser(token, fromId);
					}}
					onForward={(_, messageId) => {
						const message = s.activeMessages.find((m) => m.id === messageId);
						if (message !== undefined) setForwarding(message);
					}}
					pinnedIds={pinnedIds}
					showAuthorForGroup={showAuthorForChannelOrGroup}
					authorNames={authorNames}
					isOffline={!s.isOnline}
					suppressInlineKeyboardId={activeKeyboard?.messageId}
				/>
			</MessageSelectionProvider>
			<Modal
				opened={confirmBulkDelete}
				onClose={() => {
					if (!bulkDeleting) setConfirmBulkDelete(false);
				}}
				title={t("message.deleteSelectedTitle")}
				centered
				size="sm"
			>
				<Stack gap="md">
					<Text size="sm">
						{t("message.deleteSelectedConfirm", { count: selected.size })}
					</Text>
					{bulkError !== null && <Alert color="red">{bulkError}</Alert>}
					<Group justify="flex-end">
						<Button
							variant="default"
							disabled={bulkDeleting}
							onClick={() => setConfirmBulkDelete(false)}
						>
							{t("input.cancel")}
						</Button>
						<Button
							color="red"
							loading={bulkDeleting}
							onClick={() => {
								void deleteSelected();
							}}
						>
							{t("message.deleteSelected")}
						</Button>
					</Group>
				</Stack>
			</Modal>
			<ForwardModal
				open={forwarding !== null}
				onClose={() => setForwarding(null)}
				chats={s.chats}
				userId={userId}
				message={forwarding}
				onForward={(targetChatId) => {
					if (forwarding === null) return;
					// Forwarding can fail (undecryptable source, download or
					// upload error): keep the modal open and say so instead of
					// closing on a silent no-op.
					void s
						.handleForwardMessage(targetChatId, forwarding)
						.then((ok) => {
							if (ok) setForwarding(null);
							else emitNotification(t("error.send"));
						})
						.catch(() => {
							emitNotification(t("error.send"));
						});
				}}
			/>
			<PinnedMessagesModal
				open={pinsOpen}
				onClose={() => setPinsOpen(false)}
				loading={pinsLoading}
				messages={pins}
				canUnpin={canPin}
				authorNames={authorNames}
				onUnpin={(messageId) => {
					void togglePin(s.activeChatId ?? "", messageId);
				}}
			/>
			{chat !== undefined && (
				<ChatInfoModal
					open={infoOpen}
					onClose={() => setInfoOpen(false)}
					chat={chat}
					messages={s.activeMessages}
					userId={userId}
					token={s.activeAccount?.token}
				/>
			)}
			{s.activeChat?.type === "group" &&
				s.groupCall !== undefined &&
				(s.groupCall.call === null ||
					s.groupCall.call.chatId === s.activeChat.id) &&
				(toUiPhase(s.groupCall.phase) !== "active" || groupCallMinimized) && (
					<GroupCallBanner
						state={s.groupCall}
						activeCall={s.activeChat.activeGroupCall}
						onRestore={onRestoreGroupCall}
						supported={groupCallsSupported}
						enabled={
							groupCallStatus.available ||
							groupCallInProgress(s.groupCall.phase)
						}
						configReady={s.configLoaded}
						onJoin={onRequestGroupJoin}
					/>
				)}
			{isChannel && !isAdmin ? (
				<Paper
					withBorder
					p="sm"
					style={{
						borderRadius: 0,
						background: PANEL_BACKGROUND,
						borderTop: PANEL_BORDER,
					}}
				>
					<Text size="sm" c="dimmed" ta="center">
						{t("channel.readOnly")}
					</Text>
				</Paper>
			) : (
				<>
					{activeKeyboard !== null && s.activeChatId !== null && (
						<div
							data-testid="bot-keyboard-panel"
							style={{
								padding: "10px 12px 8px",
								background: PANEL_BACKGROUND,
								borderTop: PANEL_BORDER,
							}}
						>
							<InlineKeyboard
								chatId={s.activeChatId}
								messageId={activeKeyboard.messageId}
								markup={activeKeyboard.markup}
								variant="panel"
							/>
						</div>
					)}
					<ChatInputBar s={s} withTyping authorNames={authorNames} />
				</>
			)}
		</>
	);
}

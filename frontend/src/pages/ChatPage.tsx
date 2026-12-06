// The page composes every chat surface; the file is intentionally a single
// layout module.
/* eslint-disable max-lines */
import {
	ActionIcon,
	Alert,
	Button,
	Center,
	Group,
	Modal,
	Paper,
	Stack,
	Text,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { CheckSquare, Phone, Pin, Trash2, X } from "lucide-react";
import type * as React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AccountSwitcher } from "../AccountSwitcher.tsx";
import {
	blockUser,
	deleteChat,
	getPinnedMessages,
	pinMessage,
	unpinMessage,
} from "../api.ts";
import { directCallSession, groupCallSession } from "../calls/callUi.ts";
import { groupCallAvailability } from "../calls/groupCallAvailability.ts";
import { GroupCallManager } from "../calls/groupCallManager.ts";
import { CallOverlays } from "../components/call/CallSurfaces.tsx";
import {
	PANEL_BACKGROUND,
	PANEL_BORDER,
} from "../components/call/callPanelStyles.ts";
import { AppHeader } from "../components/chat/AppHeader.tsx";
import { AudioPlayerBar } from "../components/chat/AudioPlayerBar.tsx";
import { BackupSetupGate } from "../components/chat/BackupSetupGate.tsx";
import { useAuthorNames } from "../components/chat/bubble/MessageAuthor.tsx";
import { resolveAuthorName } from "../components/chat/bubble/MessageReplyPreview.tsx";
import { CallButton } from "../components/chat/CallButton.tsx";
import {
	ChatHeader,
	type ChatIdentity,
} from "../components/chat/ChatHeader.tsx";
import { ChatList } from "../components/chat/ChatList.tsx";
import { CreateGroupModal } from "../components/chat/CreateGroupModal.tsx";
import { ForwardModal } from "../components/chat/ForwardModal.tsx";
import { GroupCallBanner } from "../components/chat/GroupCallBanner.tsx";
import { GroupSettingsModal } from "../components/chat/GroupSettingsModal.tsx";
import {
	collectIdentityChanges,
	IdentityChangeBanner,
} from "../components/chat/IdentityChangeBanner.tsx";
import { InputBar } from "../components/chat/InputBar.tsx";
import { LocationPickerModal } from "../components/chat/LocationPickerModal.tsx";
import { MessageList } from "../components/chat/MessageList.tsx";
import { MessageSearchModal } from "../components/chat/MessageSearchModal.tsx";
import { MultiDeviceKeyModal } from "../components/chat/MultiDeviceKeyModal.tsx";
import { PinnedMessagesModal } from "../components/chat/PinnedMessagesModal.tsx";
import { RecoveryModal } from "../components/chat/RecoveryModal.tsx";
import { SearchBox } from "../components/chat/SearchBox.tsx";
import { ThreadView } from "../components/chat/ThreadView.tsx";
import { ErrorBoundary } from "../components/ErrorBoundary.tsx";
import ChatContext from "../context/ChatContext.tsx";
import {
	type MessageSelection,
	MessageSelectionProvider,
} from "../context/MessageSelectionContext.tsx";
import { chatsRepo } from "../db/chatsRepo.ts";
import { outboxRepo } from "../db/outboxRepo.ts";
import { useChatPage } from "../hooks/useChatInteraction.ts";
import { usePushNotifications } from "../hooks/usePushNotifications.ts";
import { scheduleSync } from "../sync/syncEngine.ts";
import type { Chat, MemberInfo, Message } from "../types/api.ts";
import type { UseGroupCallResult } from "../types/groupCall.ts";
import { chatFromPath, chatTitle, privateChatRef } from "../utils/chat.ts";
import { emitNotification } from "../utils/notify.ts";

type ChatPageState = ReturnType<typeof useChatPage>;

// Reading the jump target through helpers keeps the branch count of the page
// component in check (the compiler counts optional chaining and ??).
function scrollTargetId(
	target: { messageId: string; nonce: number } | null,
): string | null {
	return target?.messageId ?? null;
}

function scrollTargetNonce(
	target: { messageId: string; nonce: number } | null,
): number | undefined {
	return target?.nonce;
}

function HeaderCallButton({
	s,
	userId,
	isGroup,
	isBotChat,
	peer,
	directBusy,
	supported,
	onRequestDirectCall,
	onRequestGroupJoin,
}: {
	s: ChatPageState;
	userId: string;
	isGroup: boolean;
	isBotChat: boolean;
	peer: MemberInfo | undefined;
	directBusy: boolean;
	supported: boolean;
	onRequestDirectCall: (chatId: string) => void;
	onRequestGroupJoin: () => void;
}) {
	const { t } = useTranslation();
	if (isBotChat) return null;

	if (!isGroup) {
		return (
			<CallButton
				peer={peer}
				localUserId={userId}
				disabled={directBusy}
				onCall={() => {
					if (s.activeChatId !== null) {
						onRequestDirectCall(s.activeChatId);
					}
				}}
			/>
		);
	}

	const { available, active, reason } = groupCallAvailability(
		s.activeChat,
		s.config?.livekitEnabled === true,
	);
	const disabled = !supported || !available || s.groupCall === undefined;
	const label = supported
		? available
			? t("call.join")
			: reason === "bot"
				? t("call.error.botMember")
				: t("call.error.livekitDown")
		: t("call.error.e2eeUnsupported");

	return (
		<ActionIcon
			variant="subtle"
			color={active ? "green" : "gray"}
			size="lg"
			disabled={disabled}
			aria-label={label}
			title={label}
			onClick={onRequestGroupJoin}
		>
			<Phone size={18} />
		</ActionIcon>
	);
}

// groupCallInProgress tells whether this device is already in the call, so
// the in-chat banner must not replace a working call with an alert.
function groupCallInProgress(phase: UseGroupCallResult["phase"]): boolean {
	return phase === "active" || phase === "joining";
}

// callAvailability applies the exclusive media rule: one direct call or one
// group call per device. The header disables the button of the other
// transport; the server enforces the same rule on start, join and accept.
function callAvailability(s: ChatPageState) {
	const direct = directCallSession(s.call);
	const group =
		s.groupCall === undefined ? null : groupCallSession(s.groupCall);
	// A join in progress has no call object yet. During that window the
	// active chat is the one being joined, so it must not look like a call
	// in another chat.
	const groupChatId =
		s.groupCall?.call?.chatId ??
		(s.groupCall?.phase === "joining" ? s.activeChatId : undefined);
	const groupBusyElsewhere =
		group?.busy === true && groupChatId !== s.activeChatId;
	const otherCall: "none" | "direct" | "group" = direct.busy
		? "direct"
		: groupBusyElsewhere
			? "group"
			: "none";

	return { directBusy: direct.busy, otherCall };
}

// chatHeaderIdentity builds the identity popover of a direct chat. A group
// has the member list instead, and a peer without a handle or a bot flag has
// nothing to show.
function chatHeaderIdentity(
	s: ChatPageState,
	isGroup: boolean,
	isSelf: boolean,
	isBotChat: boolean,
	otherMember: MemberInfo | undefined,
): ChatIdentity | undefined {
	if (
		isGroup ||
		isSelf ||
		otherMember === undefined ||
		(!isBotChat && otherMember.username === undefined)
	) {
		return;
	}

	return {
		username: otherMember.username,
		isBot: isBotChat,
		encryptionMode: s.activeChat?.botEncryptionMode,
	};
}

function ChatHeaderSlot({
	s,
	userId,
	pinnedButton,
	onBack,
	onStartSelection,
	groupCallsSupported,
	onRequestDirectCall,
	onRequestGroupJoin,
}: {
	s: ChatPageState;
	userId: string;
	pinnedButton?: React.ReactNode;
	onBack?: () => void;
	onStartSelection?: () => void;
	groupCallsSupported: boolean;
	onRequestDirectCall: (chatId: string) => void;
	onRequestGroupJoin: () => void;
}): React.ReactElement | null {
	const { t } = useTranslation();

	const typingNicks =
		s.activeChatId !== null ? (s.typingUsers[s.activeChatId] ?? []) : [];
	const typingUser = typingNicks[0];

	if (s.pendingChatWith !== null) {
		return (
			<ChatHeader
				title={s.pendingChatNick ?? ""}
				badge="newChat"
				onBack={onBack}
			/>
		);
	}

	if (s.activeChat === undefined) {
		return null;
	}

	const isGroup = s.activeChat.type === "group";
	const isSelf = s.activeChat.type === "self";
	const isBotChat = s.activeChat.isBotChat === true;
	// A direct chat already names the peer in the title, so the typing line
	// is just "typing…"; a group needs the author's name.
	const typingLabel =
		typingUser !== undefined
			? isGroup
				? t("chat.typing", { nick: typingUser.nick })
				: t("chat.typingPrivate")
			: undefined;
	const otherMember =
		isGroup || isSelf
			? undefined
			: s.activeChat.members.find((m) => m.id !== userId);
	const title = isGroup
		? s.activeChat.name || t("chat.groupFallback")
		: chatTitle(s.activeChat, userId);
	const subtitle = isGroup
		? t("chat.membersCount", { count: s.activeChat.members.length })
		: undefined;
	// The header renders and ages the human status itself; groups keep the
	// member count. A bot already has the BOT badge and the lock, so it gets
	// no second "bot" line.
	const peer = isGroup || isSelf || isBotChat ? undefined : otherMember;
	// The identity popover carries the handle and the bot warning. It is
	// useless for a group (the members list has the names) and for a peer
	// without either a username or a bot flag.
	const identity = chatHeaderIdentity(
		s,
		isGroup,
		isSelf,
		isBotChat,
		otherMember,
	);
	const { directBusy } = callAvailability(s);

	return (
		<ChatHeader
			title={title}
			subtitle={subtitle}
			identity={identity}
			peer={peer}
			pinnedButton={pinnedButton}
			typingLabel={typingLabel}
			onBack={onBack}
			selectionButton={
				onStartSelection !== undefined ? (
					<ActionIcon
						variant="subtle"
						color="gray"
						size="lg"
						onClick={onStartSelection}
						aria-label={t("message.select")}
					>
						<CheckSquare size={18} />
					</ActionIcon>
				) : undefined
			}
			callButton={
				<HeaderCallButton
					s={s}
					userId={userId}
					isGroup={isGroup}
					isBotChat={isBotChat}
					peer={otherMember}
					directBusy={directBusy}
					supported={groupCallsSupported}
					onRequestDirectCall={onRequestDirectCall}
					onRequestGroupJoin={onRequestGroupJoin}
				/>
			}
			onOpenSettings={
				isGroup
					? () => {
							if (s.activeChat !== undefined) {
								void s.openGroupSettings(s.activeChat.id);
							}
						}
					: undefined
			}
		/>
	);
}

function ChatSidebar({
	s,
	userId,
	fullWidth = false,
	onDeleteChat,
	onSelectChat,
}: {
	s: ChatPageState;
	userId: string;
	fullWidth?: boolean;
	onDeleteChat?: (chat: Chat) => void;
	onSelectChat: (chatId: string) => void;
}) {
	return (
		<Paper
			component="aside"
			style={{
				width: fullWidth ? "100%" : "300px",
				minWidth: fullWidth ? 0 : "300px",
				flex: fullWidth ? 1 : undefined,
				minHeight: 0,
				overflow: "hidden",
				borderRadius: 0,
				borderRight: PANEL_BORDER,
				background: PANEL_BACKGROUND,
			}}
		>
			<Stack h="100%" gap={0} style={{ minHeight: 0 }}>
				<SearchBox
					query={s.searchQuery}
					results={s.searchResults}
					showResults={s.showSearchResults}
					onQueryChange={s.handleSearchChange}
					onSelectUser={s.selectPendingChat}
					onCreateGroup={() => s.setCreateGroupOpen(true)}
				/>
				<ChatList
					chats={s.chats}
					activeChatId={s.activeChatId}
					userId={userId}
					onSelectChat={onSelectChat}
					onDeleteChat={onDeleteChat}
				/>
			</Stack>
		</Paper>
	);
}

function ChatInputBar({
	s,
	withTyping,
	authorNames,
}: {
	s: ChatPageState;
	withTyping?: boolean;
	authorNames?: Record<string, string>;
}) {
	return (
		<InputBar
			text={s.inputText}
			onTextChange={s.setInputText}
			onSubmit={(e) => {
				void s.handleSend(e);
			}}
			editing={s.editingMessage !== null}
			onCancelEdit={s.handleCancelEdit}
			replyToNick={resolveAuthorName(s.replyToMessage?.fromNick, authorNames)}
			replyToText={s.replyToMessage?.text}
			replyToFiles={s.replyToMessage?.files}
			onCancelReply={s.cancelReply}
			onTypingStart={
				withTyping
					? () => {
							if (s.activeChatId !== null) s.handleTyping(s.activeChatId, true);
						}
					: undefined
			}
			onTypingStop={
				withTyping
					? () => {
							if (s.activeChatId !== null)
								s.handleTyping(s.activeChatId, false);
						}
					: undefined
			}
			pendingFiles={s.pendingFiles}
			onAttachFiles={s.handleAttachFiles}
			onRemoveFile={s.handleRemoveFile}
			existingFiles={s.editingMessage?.files}
			onRemoveExistingFile={s.handleRemoveExistingFile}
			pendingLocation={s.pendingLocation}
			onOpenLocationPicker={s.openLocationPicker}
			onRemovePendingLocation={s.clearPendingLocation}
			existingLocation={s.editingMessage?.location ?? null}
			onRemoveExistingLocation={s.handleRemoveExistingLocation}
		/>
	);
}

function PendingChatView({
	s,
	userId,
	onBack,
}: {
	s: ChatPageState;
	userId: string;
	onBack?: () => void;
}) {
	const { t } = useTranslation();

	return (
		<>
			<ChatHeaderSlot
				s={s}
				userId={userId}
				onBack={onBack}
				groupCallsSupported={false}
				onRequestDirectCall={() => undefined}
				onRequestGroupJoin={() => undefined}
			/>
			<div
				style={{
					flex: 1,
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
				}}
			>
				<Text ta="center" c="dimmed" size="sm">
					{t("chat.sendTo", { nick: s.pendingChatNick ?? "" })}
				</Text>
			</div>
			<ChatInputBar s={s} />
		</>
	);
}

// eslint-disable-next-line max-lines-per-function -- the chat view composes header, messages, selection and pin/forward dialogs.
function ActiveChatView({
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
	const showAuthorForGroup = s.activeChat?.type === "group";
	// Display names come from the chat members, so a renamed member is
	// labelled with the current profile name instead of the nick captured
	// in the message when it was sent. The map is memoized by its content:
	// the chat list hands out a new members array on every notification.
	const authorNames = useAuthorNames(s.activeChat?.members);
	const [pinsOpen, setPinsOpen] = useState(false);
	const [pins, setPins] = useState<Message[]>([]);
	const [pinsLoading, setPinsLoading] = useState(false);
	const [forwarding, setForwarding] = useState<Message | null>(null);
	const [selectionMode, setSelectionMode] = useState(false);
	const [selected, setSelected] = useState<Set<string>>(new Set());
	const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
	const [bulkDeleting, setBulkDeleting] = useState(false);
	const [bulkError, setBulkError] = useState<string | null>(null);
	const chat = s.activeChat;
	const groupCallStatus = groupCallAvailability(chat, groupCallsEnabled);
	const token = s.activeAccount?.token;
	const pinnedIds = new Set(chat?.pinnedMessageIds ?? []);
	const canPin =
		chat !== undefined && (chat.type !== "group" || chat.ownerId === userId);
	const identityChanges = useMemo(
		() => collectIdentityChanges(s.activeMessages),
		[s.activeMessages],
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: chat?.id is the reset trigger, not a value read in the effect.
	useEffect(() => {
		setSelectionMode(false);
		setSelected(new Set());
		setConfirmBulkDelete(false);
	}, [chat?.id]);

	const loadPins = useCallback(async () => {
		if (chat === undefined || token === undefined) return;
		setPinsLoading(true);
		try {
			const result = await getPinnedMessages(token, chat.id);
			setPins(result.messages);
		} finally {
			setPinsLoading(false);
		}
	}, [chat, token]);

	const openPins = useCallback(() => {
		setPinsOpen(true);
		void loadPins();
	}, [loadPins]);

	const togglePin = useCallback(
		async (chatId: string, messageId: string) => {
			if (chat === undefined || token === undefined) return;
			const pinned = chat.pinnedMessageIds?.includes(messageId) === true;
			if (typeof navigator !== "undefined" && !navigator.onLine) {
				await outboxRepo.enqueue({
					kind: "pin",
					opId: crypto.randomUUID(),
					chatId,
					messageId,
					pinned: !pinned,
					previousPinned: pinned,
					createdAt: new Date().toISOString(),
					attempts: 0,
				});
				scheduleSync();
			} else if (pinned) {
				await unpinMessage(token, chatId, messageId);
			} else {
				await pinMessage(token, chatId, messageId);
			}
			const current = chat.pinnedMessageIds ?? [];
			const next = pinned
				? current.filter((id) => id !== messageId)
				: [messageId, ...current];
			await chatsRepo.upsert({ ...chat, pinnedMessageIds: next });
			if (pinsOpen) await loadPins();
		},
		[chat, token, pinsOpen, loadPins],
	);

	const toggleSelected = useCallback((messageId: string) => {
		setSelected((prev) => {
			const next = new Set(prev);
			if (next.has(messageId)) next.delete(messageId);
			else next.add(messageId);

			return next;
		});
	}, []);

	const startSelection = useCallback((messageId: string) => {
		setSelectionMode(true);
		setSelected(new Set([messageId]));
	}, []);

	const clearSelection = useCallback(() => {
		setSelectionMode(false);
		setSelected(new Set());
		setBulkError(null);
	}, []);

	const selection = useMemo<MessageSelection>(
		() => ({
			mode: selectionMode,
			selected,
			toggle: toggleSelected,
			start: startSelection,
			clear: clearSelection,
		}),
		[selectionMode, selected, toggleSelected, startSelection, clearSelection],
	);

	async function deleteSelected() {
		if (chat === undefined || selected.size === 0) return;
		setBulkDeleting(true);
		setBulkError(null);
		try {
			for (const messageId of selected) {
				await s.handleDeleteMessage(chat.id, messageId);
			}
			setConfirmBulkDelete(false);
			clearSelection();
		} catch (err) {
			setBulkError(err instanceof Error ? err.message : String(err));
		} finally {
			setBulkDeleting(false);
		}
	}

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
						s.activeChatId !== null
							? () => {
									void s.loadMoreMessages(s.activeChatId);
								}
							: undefined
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
					showAuthorForGroup={showAuthorForGroup}
					authorNames={authorNames}
					isOffline={!s.isOnline}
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
			{s.activeChat?.type === "group" &&
				s.groupCall !== undefined &&
				(s.groupCall.call === null ||
					s.groupCall.call.chatId === s.activeChat.id) &&
				(s.groupCall.phase !== "active" || groupCallMinimized) && (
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
			<ChatInputBar s={s} withTyping authorNames={authorNames} />
		</>
	);
}

// eslint-disable-next-line max-lines-per-function, complexity -- the page owns layout, routing, calls and security gates until it is decomposed.
export function ChatPage() {
	const s = useChatPage();
	const { selectChat, handleOpenThread } = s;
	const { t } = useTranslation();
	const isMobile = useMediaQuery("(max-width: 48em)") === true;
	const [messageSearchOpen, setMessageSearchOpen] = useState(false);
	// A nonce distinguishes repeated jumps to the same message: openChat
	// clears the target and the next line sets it again in one batch, which
	// does not change MessageList's state.
	const [scrollTarget, setScrollTarget] = useState<{
		messageId: string;
		nonce: number;
	} | null>(null);
	const scrollNonceRef = useRef(0);
	const [chatToDelete, setChatToDelete] = useState<Chat | null>(null);
	const [deletingChat, setDeletingChat] = useState(false);
	const [groupCallMinimized, setGroupCallMinimized] = useState(false);
	const [callMinimized, setCallMinimized] = useState(false);
	const [switchTarget, setSwitchTarget] = useState<{
		kind: "group" | "direct";
		chatId: string | null;
	} | null>(null);
	const groupCallsSupported = GroupCallManager.isSupported();
	// Fail closed: until /api/config confirms an SFU, the group-call button
	// stays disabled. A failed config request must not promise a call the
	// server cannot serve.
	const groupCallsEnabled = s.config?.livekitEnabled === true;

	const requestGroupJoin = () => {
		if (callAvailability(s).otherCall !== "none") {
			setSwitchTarget({ kind: "group", chatId: s.activeChatId });
			return;
		}
		void s.groupCall?.join();
	};

	const requestDirectCall = (chatId: string) => {
		if (callAvailability(s).otherCall !== "none") {
			setSwitchTarget({ kind: "direct", chatId });
			return;
		}
		void s.startCall(chatId);
	};

	const confirmSwitch = async () => {
		const target = switchTarget;
		setSwitchTarget(null);
		if (target === null) return;

		const other = callAvailability(s).otherCall;
		if (other === "direct") {
			await s.hangupCall();
		} else if (other === "group") {
			await s.groupCall?.leave();
		}

		if (target.kind === "group") {
			await s.groupCall?.join();
			return;
		}
		if (target.chatId !== null) await s.startCall(target.chatId);
	};
	useEffect(() => {
		if (s.groupCall?.phase !== "active") setGroupCallMinimized(false);
	}, [s.groupCall?.phase]);

	useEffect(() => {
		if (s.call.phase !== "active" && s.call.phase !== "outgoing") {
			setCallMinimized(false);
		}
	}, [s.call.phase]);

	usePushNotifications(s.activeAccount?.token ?? "");

	const navigate = useNavigate();
	const deleteToken = s.activeAccount?.token;
	const currentChatId = s.activeChatId;
	const selectChatState = s.selectChat;
	const activeThread = s.activeThread;
	const closeThread = s.handleCloseThread;
	const cancelPendingChat = s.cancelPendingChat;

	const confirmDeleteChat = useCallback(async () => {
		if (chatToDelete === null || deleteToken === undefined) return;
		setDeletingChat(true);
		try {
			await deleteChat(deleteToken, chatToDelete.id);
			// The SSE event does the same, but removing locally makes the row
			// disappear even when the event is delayed.
			await chatsRepo.remove(chatToDelete.id);
			if (currentChatId === chatToDelete.id) {
				selectChatState(null);
				void navigate({
					to: "/chat",
					search: { chatId: undefined, threadId: undefined },
					replace: true,
				});
			}
			setChatToDelete(null);
		} catch {
			emitNotification(t("chat.deleteChatFailed"));
		} finally {
			setDeletingChat(false);
		}
	}, [chatToDelete, deleteToken, currentChatId, selectChatState, t, navigate]);

	const mobileChatOpen =
		isMobile &&
		(s.activeChat !== undefined ||
			s.pendingChatWith !== null ||
			s.activeThread !== null);

	const closeMobileChat = useCallback(() => {
		if (activeThread !== null) {
			closeThread();
			return;
		}
		cancelPendingChat();
		selectChatState(null);
		void navigate({
			to: "/chat",
			search: { chatId: undefined, threadId: undefined },
			replace: true,
		});
	}, [activeThread, closeThread, cancelPendingChat, selectChatState, navigate]);

	const pathname = useRouterState({
		select: (state) => state.location.pathname,
	});

	// A selection may come from a hook that does not know the router
	// (creating a group, starting a chat from search). The effect below writes
	// its canonical path once; openChat marks the chat it is already opening,
	// so a click does not produce a second history entry.
	const lastOpenedChatRef = useRef<string | null>(null);

	const navigateToChat = useCallback(
		(chat: Chat, replace = false) => {
			lastOpenedChatRef.current = chat.id;
			if (chat.type === "self") {
				void navigate({ to: "/favorite", replace });
			} else if (chat.type === "group") {
				void navigate({
					to: "/group/$groupId",
					params: { groupId: chat.id },
					replace,
				});
			} else {
				void navigate({
					to: "/chat/$chatRef",
					params: { chatRef: privateChatRef(chat, s.user?.id ?? "") },
					search: { chatId: undefined, threadId: undefined },
					replace,
				});
			}
		},
		[navigate, s.user?.id],
	);

	const openChat = useCallback(
		(chatId: string) => {
			selectChat(chatId);
			// A pending jump belongs to the chat that requested it; a manual
			// switch must not inherit a stale target.
			setScrollTarget(null);
			const chat = s.chats.find((c) => c.id === chatId);
			if (chat !== undefined) {
				navigateToChat(chat);
			}
		},
		[selectChat, s.chats, navigateToChat],
	);

	useEffect(() => {
		if (!("serviceWorker" in navigator)) return;
		function handleMessage(event: MessageEvent) {
			const data = event.data as {
				type?: string;
				chatId?: string;
				threadId?: string;
			};
			if (data.type !== "NAVIGATE_TO_CHAT") return;
			if (typeof data.chatId !== "string") return;

			openChat(data.chatId);

			if (typeof data.threadId === "string") {
				handleOpenThread(data.threadId);
			}
		}

		const sw = navigator.serviceWorker;
		sw.addEventListener("message", handleMessage);

		return () => {
			sw.removeEventListener("message", handleMessage);
		};
	}, [openChat, handleOpenThread]);

	// The address is the source of truth: /chat/<user>, /group/<id> and
	// /favorite select a chat, /chat shows the list. Waiting for the sync is
	// intentional: an unknown reference must not clear a valid selection.
	// Going back to /chat clears the selection; the first render of /chat does
	// not, because a selection can be set before its path is written.
	// The effect only follows a *changed* address (or an empty selection): a
	// chat picked by a hook (createChat/group creation) re-writes its path in
	// the effect below, and overriding it here would bounce the selection back
	// to the chat still named in the URL.
	const previousPathRef = useRef(pathname);
	useEffect(() => {
		const pathChanged = previousPathRef.current !== pathname;
		previousPathRef.current = pathname;
		const chat = chatFromPath(pathname, s.chats, s.user?.id ?? "");
		if (chat !== undefined) {
			if (
				chat.id !== s.activeChatId &&
				(pathChanged || s.activeChatId === null)
			) {
				selectChat(chat.id);
			}
		} else if (pathname === "/chat" && pathChanged) {
			selectChat(null);
		}
	}, [pathname, s.chats, s.user?.id, s.activeChatId, selectChat]);

	// Selection made outside openChat (a new group, a chat started from the
	// search) still has to appear in the address bar. The address may still
	// name another chat, so the comparison is against the chat the path
	// resolves to, not against "/chat".
	useEffect(() => {
		if (s.activeChatId === null) return;
		if (lastOpenedChatRef.current === s.activeChatId) return;
		const fromPath = chatFromPath(pathname, s.chats, s.user?.id ?? "");
		if (fromPath?.id === s.activeChatId) return;
		const chat = s.chats.find((c) => c.id === s.activeChatId);
		if (chat !== undefined) navigateToChat(chat, true);
	}, [pathname, s.activeChatId, s.chats, s.user?.id, navigateToChat]);

	// Leaving or deleting a group clears the selection while the address still
	// names the group; go back to the list instead of keeping a dead link.
	const previousActiveChatRef = useRef<string | null>(null);
	useEffect(() => {
		if (
			previousActiveChatRef.current !== null &&
			s.activeChatId === null &&
			pathname !== "/chat"
		) {
			void navigate({
				to: "/chat",
				search: { chatId: undefined, threadId: undefined },
				replace: true,
			});
		}
		previousActiveChatRef.current = s.activeChatId;
	}, [s.activeChatId, pathname, navigate]);

	// Legacy links used ?chatId=; consume them once and move to the canonical
	// path so the address stays shareable.
	const legacyChatId = new URLSearchParams(window.location.search).get(
		"chatId",
	);
	useEffect(() => {
		if (legacyChatId === null) return;
		const chat = s.chats.find((c) => c.id === legacyChatId);
		if (chat === undefined) return;

		const threadId = new URLSearchParams(window.location.search).get(
			"threadId",
		);
		selectChat(chat.id);
		navigateToChat(chat, true);

		const params = new URLSearchParams(window.location.search);
		params.delete("chatId");
		params.delete("threadId");
		const clean = params.toString();
		const base = window.location.pathname;
		window.history.replaceState({}, "", clean ? `${base}?${clean}` : base);

		if (threadId) {
			handleOpenThread(threadId);
		}
	}, [legacyChatId, s.chats, selectChat, navigateToChat, handleOpenThread]);

	if (s.activeAccount === null || s.user === null) {
		return null;
	}

	return (
		<ChatContext.Provider value={s}>
			<Stack
				h="var(--app-height, 100dvh)"
				gap={0}
				style={{ minHeight: 0, overflow: "hidden" }}
			>
				<MultiDeviceKeyModal
					activeToken={s.activeAccount?.token ?? null}
					activeScope={s.user.id}
				/>
				<MessageSearchModal
					open={messageSearchOpen}
					onClose={() => setMessageSearchOpen(false)}
					userId={s.user.id}
					chats={s.chats}
					onSelect={(chatId, messageId) => {
						openChat(chatId);
						scrollNonceRef.current += 1;
						setScrollTarget({
							messageId,
							nonce: scrollNonceRef.current,
						});
					}}
				/>
				<AccountSwitcher
					open={s.switcherOpen}
					onClose={() => s.setSwitcherOpen(false)}
					onLogout={s.logout}
				/>
				<RecoveryModal activeToken={s.activeAccount?.token ?? null} />
				<BackupSetupGate activeToken={s.activeAccount?.token ?? null} />
				<AppHeader
					accountKey={s.user.id}
					onSwitcherToggle={() => s.setSwitcherOpen(true)}
					onOpenMessageSearch={() => setMessageSearchOpen(true)}
				/>
				<AudioPlayerBar />
				<div
					style={{
						display: "flex",
						flex: 1,
						minHeight: 0,
						overflow: "hidden",
					}}
				>
					{(!isMobile || !mobileChatOpen) && (
						<ErrorBoundary>
							<ChatSidebar
								s={s}
								userId={s.user.id}
								fullWidth={isMobile}
								onDeleteChat={setChatToDelete}
								onSelectChat={openChat}
							/>
						</ErrorBoundary>
					)}
					{(!isMobile || mobileChatOpen) && (
						<Paper
							component="main"
							style={{
								flex: 1,
								minHeight: 0,
								overflow: "hidden",
								borderRadius: 0,
								background: "var(--mantine-color-dark-9)",
							}}
						>
							{s.activeThread !== null ? (
								<ThreadView />
							) : (
								<Stack
									h="100%"
									gap={0}
									style={{ minHeight: 0, overflow: "hidden" }}
								>
									{s.pendingChatWith !== null ? (
										<PendingChatView
											s={s}
											userId={s.user.id}
											onBack={isMobile ? closeMobileChat : undefined}
										/>
									) : s.activeChat === undefined ? (
										<Center style={{ flex: 1 }}>
											<Text ta="center" c="dimmed" size="sm">
												{t("chat.selectPrompt")}
											</Text>
										</Center>
									) : (
										<ActiveChatView
											s={s}
											userId={s.user.id}
											groupCallMinimized={groupCallMinimized}
											onRestoreGroupCall={() => setGroupCallMinimized(false)}
											groupCallsSupported={groupCallsSupported}
											groupCallsEnabled={groupCallsEnabled}
											onRequestGroupJoin={requestGroupJoin}
											onRequestDirectCall={requestDirectCall}
											scrollToMessageId={scrollTargetId(scrollTarget)}
											scrollToMessageNonce={scrollTargetNonce(scrollTarget)}
											onBack={isMobile ? closeMobileChat : undefined}
										/>
									)}
								</Stack>
							)}
						</Paper>
					)}
				</div>
				<CallOverlays
					s={s}
					groupCallsSupported={groupCallsSupported}
					isMobile={isMobile}
					groupCallMinimized={groupCallMinimized}
					onMinimizeGroupCall={() => setGroupCallMinimized(true)}
					onRestoreGroupCall={() => setGroupCallMinimized(false)}
					onLeaveGroupCall={() => {
						setGroupCallMinimized(false);
						void s.groupCall?.leave();
					}}
					callMinimized={callMinimized}
					onMinimizeCall={() => setCallMinimized(true)}
					onRestoreCall={() => setCallMinimized(false)}
				/>
				<Modal
					opened={switchTarget !== null}
					onClose={() => setSwitchTarget(null)}
					title={t("call.switchTitle")}
					centered
				>
					<Stack>
						<Text size="sm">
							{switchTarget?.kind === "direct"
								? t("call.switchToDirectConfirm")
								: t("call.switchConfirm")}
						</Text>
						<Group justify="flex-end">
							<Button variant="default" onClick={() => setSwitchTarget(null)}>
								{t("call.cancel")}
							</Button>
							<Button color="red" onClick={() => void confirmSwitch()}>
								{switchTarget?.kind === "direct"
									? t("call.switchToDirectAction")
									: t("call.switchConfirmAction")}
							</Button>
						</Group>
					</Stack>
				</Modal>
				<Modal
					opened={chatToDelete !== null}
					onClose={() => {
						if (!deletingChat) setChatToDelete(null);
					}}
					title={t("chat.deleteChatTitle")}
				>
					<Stack gap="md">
						<Text size="sm">
							{t("chat.deleteChatConfirm", {
								title:
									chatToDelete === null
										? ""
										: chatTitle(chatToDelete, s.user.id),
							})}
						</Text>
						<Group justify="flex-end" gap="xs">
							<Button
								variant="default"
								disabled={deletingChat}
								onClick={() => setChatToDelete(null)}
							>
								{t("accounts.cancel")}
							</Button>
							<Button
								color="red"
								loading={deletingChat}
								onClick={() => {
									void confirmDeleteChat();
								}}
							>
								{t("chat.deleteChat")}
							</Button>
						</Group>
					</Stack>
				</Modal>
				<CreateGroupModal
					open={s.createGroupOpen}
					onClose={() => s.setCreateGroupOpen(false)}
					onCreate={s.handleCreateGroup}
				/>
				<GroupSettingsModal
					open={s.groupSettingsChatId !== null}
					chat={s.groupSettings}
					onClose={s.closeGroupSettings}
					onRename={s.handleRenameGroup}
					onAddMember={s.handleAddGroupMember}
					onRemoveMember={s.handleRemoveGroupMember}
					onDelete={s.handleDeleteGroup}
					onUploadAvatar={s.handleUploadGroupAvatar}
				/>
				<LocationPickerModal
					open={s.locationPickerOpen}
					initial={s.pendingLocation}
					onClose={() => s.setLocationPickerOpen(false)}
					onConfirm={s.handleLocationConfirm}
				/>
			</Stack>
		</ChatContext.Provider>
	);
}

import { decryptFileStream } from "../e2ee/file-crypto.ts";
import { webCrypto } from "../platform/crypto.ts";
import type { Message, PendingFile } from "../types/api.ts";
import type { ChatPageState } from "../types/chat.ts";
import type { useCall } from "./useCall.ts";
import type { useChatActions } from "./useChatActions.ts";
import type { useChatList } from "./useChatList";
import type { useGroupCall } from "./useGroupCall.ts";
import type { useGroupSettings } from "./useGroupSettings";
import type { useLocationPicker } from "./useLocationPicker";
import type { useMessageEditor } from "./useMessageEditor";
import type { useMessageSearch } from "./useMessageSearch";
import type { useMessageSender } from "./useMessageSender";
import type { useMessages } from "./useMessages";
import type { usePendingFiles } from "./usePendingFiles";
import type { useThreads } from "./useThreads";
import type { useTyping } from "./useTyping";

interface ChatPageStateParts {
	account: {
		activeAccount: ChatPageState["activeAccount"];
		user: ChatPageState["user"];
		logout: ChatPageState["logout"];
	};
	ui: {
		switcherOpen: ChatPageState["switcherOpen"];
		setSwitcherOpen: ChatPageState["setSwitcherOpen"];
		config: ChatPageState["config"];
		configLoaded: ChatPageState["configLoaded"];
		inputText: ChatPageState["inputText"];
		setInputText: ChatPageState["setInputText"];
		handleSend: ChatPageState["handleSend"];
		handleSendThreadMessage: ChatPageState["handleSendThreadMessage"];
	};
	chatList: ReturnType<typeof useChatList>;
	messages: ReturnType<typeof useMessages>;
	threads: ReturnType<typeof useThreads>;
	typing: ReturnType<typeof useTyping>;
	pendingFiles: ReturnType<typeof usePendingFiles>;
	sender: ReturnType<typeof useMessageSender>;
	location: ReturnType<typeof useLocationPicker>;
	search: ReturnType<typeof useMessageSearch>;
	editor: ReturnType<typeof useMessageEditor>;
	groups: ReturnType<typeof useGroupSettings>;
	actions: ReturnType<typeof useChatActions>;
	call: ReturnType<typeof useCall>;
	groupCall: ReturnType<typeof useGroupCall>;
	status: {
		isOnline: ChatPageState["isOnline"];
		syncState: ChatPageState["syncState"];
	};
}

// forwardAttachments downloads each attachment, decrypts it when the source
// message carried a key, and returns a pending file ready for the normal
// encrypted upload path. The caller revokes the blob URLs after send.
async function forwardAttachments(
	message: Message,
	token: string | undefined,
): Promise<PendingFile[]> {
	const out: PendingFile[] = [];
	for (const file of message.files ?? []) {
		const key =
			(file.hash === undefined ? undefined : message.fileKeys?.[file.hash]) ??
			message.fileKeys?.[file.id];
		const headers: Record<string, string> = {};
		if (token !== undefined) headers.Authorization = `Bearer ${token}`;
		const response = await fetch(file.url, { headers });
		if (!response.ok) throw new Error(`forward fetch ${response.status}`);
		const blob = await response.blob();
		let plain = blob;
		if (key !== undefined) {
			const plainBytes = await decryptFileStream(
				new Uint8Array(await blob.arrayBuffer()),
				key,
			);
			plain = new Blob([plainBytes as unknown as ArrayBuffer], {
				type: file.mimeType,
			});
		}
		const local = new File([plain], file.originalName, { type: file.mimeType });
		out.push({
			id: webCrypto.randomUUID(),
			file: local,
			blobUrl: URL.createObjectURL(plain),
			originalName: file.originalName,
			size: plain.size,
			mimeType: file.mimeType,
			fileType: file.fileType,
			encrypted: true,
		});
	}
	return out;
}

export function buildChatPageState(parts: ChatPageStateParts): ChatPageState {
	return {
		activeAccount: parts.account.activeAccount,
		user: parts.account.user,
		logout: parts.account.logout,
		switcherOpen: parts.ui.switcherOpen,
		setSwitcherOpen: parts.ui.setSwitcherOpen,
		config: parts.ui.config,
		configLoaded: parts.ui.configLoaded,
		inputText: parts.ui.inputText,
		setInputText: parts.ui.setInputText,
		handleSend: parts.ui.handleSend,
		handleSendThreadMessage: parts.ui.handleSendThreadMessage,
		...parts.chatList,
		activeMessages: parts.messages.messages,
		hasMore: parts.messages.hasMore,
		isLoadingMore: parts.messages.isLoadingMore,
		loadMoreMessages: parts.messages.loadMore,
		threads: parts.threads.threads,
		messageToThread: parts.threads.messageToThread,
		activeThreadId: parts.threads.activeThreadId,
		activeThread: parts.threads.activeThread,
		activeThreadMessages: parts.threads.activeThreadMessages,
		threadHasMore: parts.threads.threadHasMore,
		threadIsLoadingMore: parts.threads.threadIsLoadingMore,
		handleOpenThread: parts.threads.openThread,
		handleCloseThread: parts.threads.closeThread,
		loadMoreThreadMessages: parts.threads.loadMoreThreadMessages,
		handleCreateThread: parts.threads.createThread,
		typingUsers: parts.typing.typingUsers,
		handleTyping: parts.typing.handleTyping,
		pendingFiles: parts.pendingFiles.pendingFiles,
		handleAttachFiles: parts.pendingFiles.handleAttachFiles,
		handleRemoveFile: parts.actions.handleRemoveFile,
		searchQuery: parts.search.searchQuery,
		searchResults: parts.search.searchResults,
		channelResults: parts.search.channelResults,
		showSearchResults: parts.search.showSearchResults,
		handleSearchChange: parts.search.handleSearchChange,
		pendingChatWith: parts.search.pendingChatWith,
		pendingChatNick: parts.search.pendingChatNick,
		pendingChatIsBot: parts.search.pendingChatIsBot,
		selectPendingChat: parts.search.selectPendingChat,
		cancelPendingChat: parts.search.clearPendingChat,
		handleDeleteMessage: parts.sender.deleteMessage,
		handleForwardMessage: async (targetChatId, message) => {
			if (message.undecryptable === true) return false;
			if (
				message.text.trim() === "" &&
				(message.files ?? []).length === 0 &&
				message.location === undefined
			) {
				return false;
			}
			const token = parts.account.activeAccount?.token;
			let pendingFiles: PendingFile[] = [];
			let stored = false;
			try {
				pendingFiles = await forwardAttachments(message, token);
				stored = await parts.sender.sendMessage({
					chatId: targetChatId,
					text: message.text,
					location: message.location,
					pendingFiles,
				});
				return stored;
			} catch {
				return false;
			} finally {
				// A stored row renders the forwarded photo from these previews
				// until the server copy replaces it; the row owns them then.
				if (!stored) {
					for (const file of pendingFiles) {
						URL.revokeObjectURL(file.blobUrl);
					}
				}
			}
		},
		editingMessage: parts.editor.editingMessage,
		handleStartEdit: parts.editor.handleStartEdit,
		handleCancelEdit: parts.actions.handleCancelEdit,
		handleRemoveExistingFile: parts.editor.handleRemoveExistingFile,
		handleRemoveExistingLocation: parts.editor.handleRemoveExistingLocation,
		replyToMessage: parts.editor.replyToMessage,
		handleReply: parts.editor.handleReply,
		cancelReply: parts.editor.cancelReply,
		handleRetryMessage: parts.sender.retryMessage,
		handleCancelSendMessage: parts.sender.cancelSendMessage,
		handleDeleteThreadMessage: parts.actions.handleDeleteThreadMessage,
		handleRetryThreadMessage: parts.actions.handleRetryThreadMessage,
		...parts.location,
		...parts.groups,
		call: parts.call.state,
		groupCall: parts.groupCall,
		startCall: parts.call.start,
		acceptCall: parts.call.accept,
		rejectCall: parts.call.reject,
		hangupCall: parts.call.hangup,
		toggleCallMute: parts.call.toggleMute,
		toggleCallCamera: parts.call.toggleCamera,
		switchCallCamera: parts.call.switchCamera,
		dismissCall: parts.call.dismiss,
		isOnline: parts.status.isOnline,
		syncState: parts.status.syncState,
	};
}

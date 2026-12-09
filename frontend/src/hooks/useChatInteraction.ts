import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatPageState } from "../types/chat.ts";
import { buildChatPageState } from "./chatPageAssembly.ts";
import { useAuth } from "./useAuth";
import { useCall } from "./useCall.ts";
import { useChatActions } from "./useChatActions.ts";
import { useChatLifecycle } from "./useChatLifecycle.ts";
import { useChatList } from "./useChatList";
import { useChatSubmit } from "./useChatSubmit";
import { useGroupCall } from "./useGroupCall.ts";
import { useGroupSettings } from "./useGroupSettings";
import { useLocationPicker } from "./useLocationPicker";
import { useMessageEditor } from "./useMessageEditor";
import { useMessageSearch } from "./useMessageSearch";
import { useMessageSender } from "./useMessageSender";
import { useMessages } from "./useMessages";
import { useNetworkStatus } from "./useNetworkStatus";
import { usePendingFiles } from "./usePendingFiles";
import { useServerConfig } from "./useServerConfig";
import { useSyncStatus } from "./useSyncStatus";
import { useThreads } from "./useThreads";
import { useTyping } from "./useTyping";

// Cap for per-conversation input drafts kept in memory.
const MAX_DRAFTS = 50;

// eslint-disable-next-line max-lines-per-function -- the page hook composes chat list, composer, threads and calls; decomposition is a tracked follow-up.
export function useChatPage(): ChatPageState {
	const { activeAccount, logout, sessionExpired, refreshAccountToken } =
		useAuth();
	const user = activeAccount?.user ?? null;
	const token = activeAccount?.token;
	const { config, loaded: configLoaded } = useServerConfig(token);
	const [switcherOpen, setSwitcherOpen] = useState(false);
	const [inputText, setInputTextState] = useState("");
	// Per-chat/per-account (+thread) drafts so switching chats or accounts
	// neither loses text nor leaks it into another conversation. Every
	// keystroke is written through to the map, so switching only loads.
	const [drafts, setDrafts] = useState<Record<string, string>>({});
	// User search feeds the composer key (pending chat): the draft of an
	// active conversation must not leak into a new private chat.
	const search = useMessageSearch(token);

	const chatList = useChatList({ token });
	const messages = useMessages({ token, chatId: chatList.activeChatId });
	const threads = useThreads({ token, chatId: chatList.activeChatId });
	// A thread belongs to exactly one chat. After switching chats the old id
	// may still be in state while its thread record is gone; using it would
	// address a thread of another chat and lose the message server-side.
	const activeThreadId =
		threads.activeThread !== null &&
		threads.activeThread.chatId === chatList.activeChatId
			? threads.activeThreadId
			: null;
	const draftKey = `${user?.id ?? "anon"}::${chatList.activeChatId ?? "none"}::${activeThreadId ?? "main"}::${search.pendingChatWith ?? ""}`;
	// Load the stored draft only when switching conversations. Keystrokes go
	// through setInputText (which writes both the field and the map), so
	// re-running on every drafts change would redo the same setState on
	// each keystroke. The closure holds the drafts of the render that
	// changed the key, which is exactly the current map at switch time.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the draft map is read only on a conversation switch, see above
	useEffect(() => {
		setInputTextState(drafts[draftKey] ?? "");
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [draftKey]);
	const setInputText = useCallback(
		(value: string) => {
			setInputTextState(value);
			setDrafts((prev) => {
				if (prev[draftKey] === value) return prev;
				const next = { ...prev, [draftKey]: value };
				// Bound memory: drop the oldest entries past the cap.
				const keys = Object.keys(next);
				if (keys.length > MAX_DRAFTS) {
					for (const k of keys.slice(0, keys.length - MAX_DRAFTS)) {
						delete next[k];
					}
				}
				return next;
			});
		},
		[draftKey],
	);
	const typing = useTyping({ token });
	const pendingFiles = usePendingFiles();
	const sender = useMessageSender({ token });
	const location = useLocationPicker();
	const editor = useMessageEditor(
		messages.messages,
		threads.activeThreadMessages,
	);
	const groups = useGroupSettings({
		token,
		userId: user?.id,
		activeChatId: chatList.activeChatId,
		selectChat: chatList.selectChat,
	});

	// Attachments, the picked location, the reply target and the edit target
	// are conversation state, not page state. Keeping them across a switch
	// sends one conversation's private content to another. A ref compares the
	// conversation key after every render; the alternative (a dependency
	// array with draftKey) cannot express "run only when this key changes"
	// without also re-running on every callback identity change.
	const conversationRef = useRef(draftKey);
	useEffect(() => {
		if (conversationRef.current === draftKey) return;
		conversationRef.current = draftKey;
		editor.clearEditing();
		editor.clearReply();
		pendingFiles.clearAllPendingFiles();
		location.clearPendingLocation();
	});

	// Entering edit mode replaces the composer draft with the message text.
	// The draft (text and reply target) is kept so cancelling the edit brings
	// it back instead of wiping what the user was writing.
	const editDraft = useRef<{
		text: string;
		reply: typeof editor.replyToMessage;
	} | null>(null);
	const { handleStartEdit: startEditingMessage, clearReply: clearReplyTarget } =
		editor;
	const startEdit = useCallback(
		(...args: Parameters<typeof startEditingMessage>) => {
			const text = args[2];
			if (editor.editingMessage === null) {
				editDraft.current = {
					text: inputText,
					reply: editor.replyToMessage,
				};
			}
			startEditingMessage(...args);
			clearReplyTarget();
			setInputText(text);
		},
		[
			editor.editingMessage,
			editor.replyToMessage,
			inputText,
			startEditingMessage,
			clearReplyTarget,
			setInputText,
		],
	);

	const restoreEditDraft = useCallback(() => {
		const draft = editDraft.current;
		editDraft.current = null;
		editor.clearEditing();
		setInputText(draft?.text ?? "");
		if (draft?.reply !== null && draft?.reply !== undefined) {
			editor.setReplyToMessage(draft.reply);
		}
		// Attachments and the picked location belong to the draft, not to the
		// edit: they stay attached while the edit text is discarded.
	}, [editor, setInputText]);

	// A user picked from the search becomes a pending chat. It owns the
	// composer from now on: an open thread or an edit of the current chat must
	// not receive (or silently swallow) the first message meant for the new
	// contact.
	const selectPendingChat = useCallback(
		(...args: Parameters<typeof search.selectPendingChat>) => {
			search.selectPendingChat(...args);
			threads.closeThread();
			editor.clearEditing();
			editor.clearReply();
		},
		[search, threads, editor],
	);

	const isOnline = useNetworkStatus();
	const syncState = useSyncStatus();
	const call = useCall(token, user?.id);
	const groupCall = useGroupCall({
		token,
		chatId: chatList.activeChatId,
		userId: user?.id,
		memberIds: chatList.activeChat?.members.map((member) => member.id) ?? [],
	});

	useChatLifecycle({
		token,
		userId: user?.id,
		addTypingUser: typing.addTypingUser,
		clearTyping: typing.clearTyping,
		refreshAccountToken,
		sessionExpired,
		callManager: call.manager ?? undefined,
		onGroupCallKey: (payload) => {
			void groupCall.handleKeyEvent(payload);
		},
		onGroupCallUpdated: (callUpdate, event) => {
			void groupCall.handleCallUpdate(callUpdate, event);
		},
	});

	const {
		handleRemoveFile,
		handleCancelEdit,
		handleDeleteThreadMessage,
		handleRetryThreadMessage,
	} = useChatActions({
		activeChatId: chatList.activeChatId,
		removeFile: pendingFiles.handleRemoveFile,
		cancelEdit: restoreEditDraft,
		deleteMessage: sender.deleteMessage,
		retryMessage: sender.retryMessage,
	});
	const actions = {
		handleRemoveFile,
		handleCancelEdit,
		handleDeleteThreadMessage,
		handleRetryThreadMessage,
	};

	const handleSubmit = useChatSubmit({
		token,
		user,
		inputText,
		pendingFiles: pendingFiles.pendingFiles,
		pendingLocation: location.pendingLocation,
		editingMessage: editor.editingMessage,
		pendingChatWith: search.pendingChatWith,
		pendingChatIsBot: search.pendingChatIsBot,
		activeChatId: chatList.activeChatId,
		activeThreadId,
		replyToMessage: editor.replyToMessage,
		sendMessage: sender.sendMessage,
		editMessage: sender.editMessage,
		selectChat: chatList.selectChat,
		closeThread: threads.closeThread,
		removePendingFiles: pendingFiles.removePendingFiles,
		clearEditing: editor.clearEditing,
		clearPendingChat: search.clearPendingChat,
		clearReply: editor.clearReply,
		clearPendingLocation: location.clearPendingLocation,
		setInputText,
	});

	// The returned handlers read the edit-draft ref only from event handlers;
	// the compiler cannot prove that across the state object boundary.
	// eslint-disable-next-line react-hooks/refs
	return buildChatPageState({
		account: { activeAccount: activeAccount ?? null, user, logout },
		ui: {
			switcherOpen,
			setSwitcherOpen,
			config,
			configLoaded,
			inputText,
			setInputText,
			handleSend: handleSubmit,
			handleSendThreadMessage: handleSubmit,
		},
		chatList,
		messages,
		threads: { ...threads, activeThreadId },
		typing,
		pendingFiles,
		sender,
		location,
		search: { ...search, selectPendingChat },
		editor: { ...editor, handleStartEdit: startEdit },
		groups,
		actions,
		call,
		groupCall,
		status: { isOnline, syncState },
	});
}

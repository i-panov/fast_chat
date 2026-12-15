import type {
	ChannelSearchResult,
	Chat,
	FileInfo,
	Location,
	Message,
	PendingFile,
	Thread,
	TypingPayload,
	User,
} from "./api.ts";
import type { CallView } from "./call.ts";
import type { UseGroupCallResult } from "./groupCall.ts";

export interface EditingMessage {
	chatId: string;
	messageId: string;
	text: string;
	files?: FileInfo[];
	// IDs of attachments the user removed from the original message. The
	// sender needs the explicit list because edit compares it with the
	// stored files, not with the filtered preview.
	filesToRemove?: string[];
	threadId?: string;
	location?: Location | null;
}

export interface ReplyTarget {
	chatId: string;
	messageId: string;
	fromNick: string;
	text: string;
	files?: FileInfo[];
}

export interface ChatPageState {
	groupCall?: UseGroupCallResult;
	activeAccount: { token: string; user: { id: string; nick: string } } | null;
	user: { id: string; nick: string } | null;
	logout: () => void;

	switcherOpen: boolean;
	setSwitcherOpen: (open: boolean) => void;

	chats: Chat[];
	activeChatId: string | null;
	activeChat: Chat | undefined;
	selectChat: (chatId: string | null) => void;

	activeMessages: Array<Message & { status: "sent" | "queued" | "failed" }>;
	hasMore: boolean;
	isLoadingMore: boolean;
	loadMoreMessages: (chatId: string | null) => Promise<void>;

	threads: Record<string, Thread>;
	messageToThread: Record<string, string>;
	activeThreadId: string | null;
	activeThread: Thread | null;
	activeThreadMessages: Message[];
	threadHasMore: boolean;
	threadIsLoadingMore: boolean;
	handleOpenThread: (threadId: string) => void;
	handleCloseThread: () => void;
	loadMoreThreadMessages: () => Promise<void>;
	handleCreateThread: (chatId: string, messageId: string) => Promise<void>;

	typingUsers: Record<string, TypingPayload[]>;
	handleTyping: (chatId: string, active: boolean) => void;

	pendingFiles: PendingFile[];
	handleAttachFiles: (files: File[]) => void | Promise<void>;
	handleRemoveFile: (id: string) => void;

	config: {
		messageEditTTL: number;
		messageDeleteTTL: number;
		livekitEnabled?: boolean;
	} | null;
	// configLoaded distinguishes "the request has not finished" from
	// "LiveKit is disabled": the group-call banner must stay quiet while the
	// config is in flight instead of flashing a red "SFU unavailable" alert.
	configLoaded?: boolean;

	searchQuery: string;
	searchResults: User[];
	channelResults: ChannelSearchResult[];
	showSearchResults: boolean;
	handleSearchChange: (value: string) => void;

	pendingChatWith: string | null;
	pendingChatIsBot?: boolean;
	pendingChatNick: string | null;
	selectPendingChat: (withUserId: string, withUserNick: string) => void;
	cancelPendingChat: () => void;

	inputText: string;
	setInputText: (v: string) => void;

	handleSend: (e: React.FormEvent<HTMLFormElement>) => Promise<void>;
	handleSendThreadMessage: (
		e: React.FormEvent<HTMLFormElement>,
	) => Promise<void>;

	handleDeleteMessage: (
		chatId: string,
		messageId: string,
	) => void | Promise<void>;

	editingMessage: EditingMessage | null;
	handleStartEdit: (
		chatId: string,
		messageId: string,
		text: string,
		files?: FileInfo[],
		threadId?: string,
	) => void;
	handleCancelEdit: () => void;
	handleRemoveExistingFile: (fileId: string) => void;
	handleRemoveExistingLocation: () => void;

	replyToMessage: ReplyTarget | null;
	handleReply: (chatId: string, messageId: string) => void;
	cancelReply: () => void;

	handleRetryMessage: (chatId: string, messageId: string) => Promise<void>;
	handleCancelSendMessage: (
		chatId: string,
		messageId: string,
		threadId?: string,
	) => Promise<void>;
	handleForwardMessage: (
		targetChatId: string,
		message: Message,
	) => Promise<boolean>;
	handleDeleteThreadMessage: (threadId: string, messageId: string) => void;
	handleRetryThreadMessage: (
		threadId: string,
		messageId: string,
	) => Promise<void>;

	pendingLocation: Location | null;
	locationPickerOpen: boolean;
	setLocationPickerOpen: (v: boolean) => void;
	openLocationPicker: () => void;
	handleLocationConfirm: (loc: Location) => void;
	clearPendingLocation: () => void;

	createGroupOpen: boolean;
	setCreateGroupOpen: (v: boolean) => void;
	handleCreateGroup: (name: string, memberIds: string[]) => Promise<void>;
	createChannelOpen: boolean;
	setCreateChannelOpen: (v: boolean) => void;
	handleCreateChannel: (input: {
		name: string;
		description: string;
		encryptionMode: "server" | "e2ee";
		username: string;
	}) => Promise<void>;
	groupSettingsChatId: string | null;
	groupSettings: Chat | null;
	openGroupSettings: (chatId: string) => Promise<void>;
	closeGroupSettings: () => void;
	handleRenameGroup: (name: string) => Promise<void>;
	handleAddGroupMember: (userId: string) => Promise<void>;
	handleRemoveGroupMember: (userId: string) => Promise<void>;
	handleDeleteGroup: () => Promise<void>;
	handleUploadGroupAvatar: (file: File) => Promise<void>;

	isOnline: boolean;
	syncState: "idle" | "syncing" | "error";

	call: CallView;
	startCall: (chatId: string) => Promise<void>;
	acceptCall: () => Promise<void>;
	rejectCall: () => Promise<void>;
	hangupCall: () => Promise<void>;
	toggleCallMute: () => void;
	toggleCallCamera: () => void;
	switchCallCamera?: () => void;
	dismissCall: () => void;
}

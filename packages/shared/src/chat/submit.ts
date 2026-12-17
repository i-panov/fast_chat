import { createChat } from "../api/index.ts";
import { chatsRepo } from "../repositories.ts";
import { getNetwork, getNotifications } from "../runtime.ts";
import { queueChatIntent } from "../sync/outbox/chatIntents.ts";
import type { Location } from "../types/api.ts";
import type { EditingMessage, ReplyTarget } from "../types/chat.ts";
import type {
	EditMessageParams,
	PendingFileForSend,
	SendMessageParams,
} from "./messageSender.ts";

const SEND_FAILED_KEY = "error.send";
const PENDING_INTENT_TOAST = "chat.pendingIntentQueued";

export interface ChatSubmitDeps {
	token: string | undefined;
	user: { id: string } | null;
	inputText: string;
	pendingFiles: PendingFileForSend[];
	pendingLocation: Location | null;
	editingMessage: EditingMessage | null;
	pendingChatWith: string | null;
	pendingChatIsBot?: boolean;
	activeChatId: string | null;
	activeThreadId: string | null;
	replyToMessage: ReplyTarget | null;
	sendMessage: (opts: SendMessageParams) => Promise<boolean | undefined>;
	editMessage: (opts: EditMessageParams) => Promise<boolean | undefined>;
	selectChat: (id: string) => void;
	closeThread: () => void;
	removePendingFiles: (fileIds: string[], keepObjectUrls?: boolean) => void;
	clearEditing: () => void;
	clearPendingChat: () => void;
	clearReply: () => void;
	clearPendingLocation: () => void;
	setInputText: (text: string) => void;
}

interface ComposerSnapshot {
	text: string;
	fileIds: string[];
	location: Location | null;
	replyId: string | null;
}

export function snapshotComposer(deps: {
	inputText: string;
	pendingFiles: PendingFileForSend[];
	pendingLocation: Location | null;
	replyToMessage: ReplyTarget | null;
}): ComposerSnapshot {
	return {
		text: deps.inputText,
		fileIds: deps.pendingFiles.map((f) => f.id),
		location: deps.pendingLocation,
		replyId: deps.replyToMessage?.messageId ?? null,
	};
}

async function sendToPendingChat(
	ctx: ChatSubmitDeps,
	text: string,
	clearSent: () => void,
): Promise<void> {
	const {
		token,
		pendingFiles,
		pendingLocation,
		pendingChatWith,
		pendingChatIsBot,
		sendMessage,
		selectChat,
		closeThread,
		clearPendingChat,
	} = ctx;
	if (token === undefined || pendingChatWith === null) return;
	if (!getNetwork().isOnline()) {
		try {
			await queueChatIntent({
				kind: "createPrivate",
				withUserId: pendingChatWith,
				withUserIsBot: pendingChatIsBot,
				createdAt: new Date().toISOString(),
			});
		} catch {
			getNotifications().notify(SEND_FAILED_KEY);
			return;
		}
		getNotifications().notify(PENDING_INTENT_TOAST);
		return;
	}
	try {
		const { chat } = await createChat(token, {
			type: "private",
			withUserId: pendingChatWith,
			withUserIsBot: pendingChatIsBot,
		});
		await chatsRepo.upsert(chat);
		selectChat(chat.id);
		closeThread();
		clearPendingChat();
		const ok = await sendMessage({
			chatId: chat.id,
			text,
			pendingFiles: pendingFiles.length > 0 ? pendingFiles : undefined,
			location: pendingLocation ?? undefined,
		});
		if (ok === false) return;
	} catch {
		getNotifications().notify(SEND_FAILED_KEY);
		return;
	}
	clearSent();
}

export async function sendFromComposer(
	ctx: ChatSubmitDeps,
	getLatest: () => ChatSubmitDeps,
): Promise<void> {
	const {
		token,
		inputText,
		pendingFiles,
		pendingLocation,
		editingMessage,
		pendingChatWith,
		activeChatId,
		activeThreadId,
		replyToMessage,
		sendMessage,
		editMessage,
		removePendingFiles,
		clearEditing,
		clearReply,
		clearPendingLocation,
		setInputText,
	} = ctx;

	const text = inputText.trim();
	if (token === undefined) return;
	const hasExistingEditContent =
		editingMessage !== null &&
		((editingMessage.files?.length ?? 0) > 0 ||
			editingMessage.location !== null);
	if (
		!text &&
		pendingFiles.length === 0 &&
		!pendingLocation &&
		!hasExistingEditContent
	) {
		return;
	}

	const snapshot = snapshotComposer({
		inputText,
		pendingFiles,
		pendingLocation,
		replyToMessage,
	});

	const clearSent = () => {
		const latest = getLatest();
		if (latest.inputText === snapshot.text) setInputText("");
		if (latest.pendingLocation === snapshot.location) clearPendingLocation();
		if ((latest.replyToMessage?.messageId ?? null) === snapshot.replyId) {
			clearReply();
		}
		const stillPending = new Set(latest.pendingFiles.map((f) => f.id));
		const sentIds = snapshot.fileIds.filter((id) => stillPending.has(id));
		if (sentIds.length > 0) {
			removePendingFiles(sentIds, true);
		}
	};

	if (editingMessage !== null) {
		const nextLocation =
			pendingLocation ??
			(editingMessage.location === undefined
				? undefined
				: editingMessage.location);
		try {
			const ok = await editMessage({
				chatId: editingMessage.chatId,
				messageId: editingMessage.messageId,
				text,
				pendingFiles: pendingFiles.length > 0 ? pendingFiles : undefined,
				filesToRemove: editingMessage.filesToRemove,
				location: nextLocation,
				clearLocation: nextLocation === null,
				threadId: editingMessage.threadId,
			});
			if (ok === false) return;
		} catch {
			getNotifications().notify(SEND_FAILED_KEY);
			return;
		}
		clearEditing();
		clearSent();
	} else if (pendingChatWith !== null) {
		await sendToPendingChat(ctx, text, clearSent);
	} else if (activeThreadId !== null && activeChatId === null) {
		return;
	} else if (activeChatId !== null) {
		try {
			const ok = await sendMessage({
				chatId: activeChatId,
				text,
				pendingFiles: pendingFiles.length > 0 ? pendingFiles : undefined,
				location: pendingLocation ?? undefined,
				replyToId: replyToMessage?.messageId,
				threadId: activeThreadId ?? undefined,
			});
			if (ok === false) return;
		} catch {
			getNotifications().notify(SEND_FAILED_KEY);
			return;
		}
		clearSent();
	}
}

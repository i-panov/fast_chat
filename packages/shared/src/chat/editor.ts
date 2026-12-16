import type { Message } from "../types/api.ts";
import type { EditingMessage, ReplyTarget } from "../types/chat.ts";

export function findEditableMessage(
	messageId: string,
	activeMessages: readonly Message[],
	activeThreadMessages: readonly Message[],
): Message | undefined {
	return (
		activeMessages.find((m) => m.id === messageId) ??
		activeThreadMessages.find((m) => m.id === messageId)
	);
}

export function buildEditingMessage(params: {
	chatId: string;
	messageId: string;
	text: string;
	files?: EditingMessage["files"];
	threadId?: string;
	message: Message | undefined;
}): EditingMessage {
	return {
		chatId: params.chatId,
		messageId: params.messageId,
		text: params.text,
		files: params.files,
		filesToRemove: [],
		threadId: params.threadId,
		location: params.message?.location ?? null,
	};
}

export function removeExistingFile(
	prev: EditingMessage | null,
	fileId: string,
): EditingMessage | null {
	if (prev === null) return null;
	const removed = prev.filesToRemove ?? [];
	return {
		...prev,
		files: prev.files?.filter((f) => f.id !== fileId),
		filesToRemove: removed.includes(fileId) ? removed : [...removed, fileId],
	};
}

export function removeExistingLocation(
	prev: EditingMessage | null,
): EditingMessage | null {
	if (prev === null) return null;
	return { ...prev, location: null };
}

export function buildReplyTarget(
	chatId: string,
	message: Message | undefined,
): ReplyTarget | null {
	if (message === undefined) return null;
	return {
		chatId,
		messageId: message.id,
		fromNick: message.fromNick,
		text: message.text,
		files: message.files,
	};
}

import type {
	EditMessageOptions,
	Message,
	ReactionSummary,
	Thread,
} from "../types/api.ts";
import { request } from "./client.ts";

export interface GetMessagesQuery {
	limit?: number;
	before?: string;
	missingIDs?: string[];
}

export function getMessages(
	token: string,
	chatId: string,
	query: GetMessagesQuery = {},
) {
	return request<{ messages: Message[]; nextCursor?: string }>(
		`/api/chats/${encodeURIComponent(chatId)}/messages/query`,
		token,
		{
			method: "POST",
			body: JSON.stringify(query),
		},
	);
}

export interface SendMessageParams {
	chatId: string;
	text: string;
	id: string;
	replyToId?: string;
	fileIDs?: string[];
	fileHashes?: string[];
	threadId?: string;
	encrypted?: boolean;
	encryptedPayload?: string;
	location?: { lat: number; lng: number };
	mentions?: string[];
}

export function sendMessage(token: string, params: SendMessageParams) {
	const path =
		params.threadId === undefined
			? `/api/chats/${encodeURIComponent(params.chatId)}/messages`
			: `/api/chats/${encodeURIComponent(params.chatId)}/threads/${encodeURIComponent(params.threadId)}/messages`;
	return request<{ message: Message }>(path, token, {
		method: "POST",
		body: JSON.stringify({
			id: params.id,
			text: params.text,
			replyToId: params.replyToId,
			fileIDs: params.fileIDs,
			fileHashes: params.fileHashes,
			encrypted: params.encrypted,
			encryptedPayload: params.encryptedPayload,
			location: params.location,
			mentions: params.mentions,
		}),
	});
}

export function deleteMessage(
	token: string,
	chatId: string,
	messageId: string,
) {
	return request<{ status: string }>(
		`/api/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}`,
		token,
		{ method: "DELETE" },
	);
}

export function addMessageReaction(
	token: string,
	chatId: string,
	messageId: string,
	emoji: string,
) {
	return request<{ reactions: ReactionSummary[] }>(
		`/api/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/reactions`,
		token,
		{ method: "POST", body: JSON.stringify({ emoji }) },
	);
}

export function removeMessageReaction(
	token: string,
	chatId: string,
	messageId: string,
	emoji: string,
) {
	return request<{ reactions: ReactionSummary[] }>(
		`/api/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/reactions/${encodeURIComponent(emoji)}`,
		token,
		{ method: "DELETE" },
	);
}

export function markMessagesRead(
	token: string,
	chatId: string,
	messageIDs: string[],
) {
	return request<{ status: string }>("/api/messages/read", token, {
		method: "POST",
		body: JSON.stringify({ chatId, messageIDs }),
	});
}

export interface EditMessageParams {
	chatId: string;
	messageId: string;
	text: string;
	fileIDs?: string[];
	fileHashes?: string[];
	opts?: EditMessageOptions;
	// Older flat shape, still accepted so an existing caller does not lose the
	// flag. The outbox passes opts.
	clearLocation?: boolean;
	threadId?: string;
	encrypted?: boolean;
	encryptedPayload?: string;
	mentions?: string[];
}

function buildEditBody(params: EditMessageParams): Record<string, unknown> {
	const body: Record<string, unknown> = { text: params.text };
	if (params.fileIDs !== undefined) body.fileIDs = params.fileIDs;
	if (params.fileHashes !== undefined) body.fileHashes = params.fileHashes;
	if (params.opts?.clearLocation === true || params.clearLocation === true) {
		body.clearLocation = true;
	}
	if (params.encrypted === true) {
		body.encrypted = true;
		body.encryptedPayload = params.encryptedPayload;
	}
	if (params.mentions !== undefined) {
		body.mentions = params.mentions;
	}
	return body;
}

export function editMessage(token: string, params: EditMessageParams) {
	const path =
		params.threadId === undefined
			? `/api/chats/${encodeURIComponent(params.chatId)}/messages/${encodeURIComponent(params.messageId)}`
			: `/api/chats/${encodeURIComponent(params.chatId)}/threads/${encodeURIComponent(params.threadId)}/messages/${encodeURIComponent(params.messageId)}`;
	return request<{ message: Message }>(path, token, {
		method: "PATCH",
		body: JSON.stringify(buildEditBody(params)),
	});
}

export function pinMessage(token: string, chatId: string, messageId: string) {
	return request<{ status: string }>(
		`/api/chats/${encodeURIComponent(chatId)}/pins/${encodeURIComponent(messageId)}`,
		token,
		{ method: "POST" },
	);
}

export function unpinMessage(token: string, chatId: string, messageId: string) {
	return request<{ status: string }>(
		`/api/chats/${encodeURIComponent(chatId)}/pins/${encodeURIComponent(messageId)}`,
		token,
		{ method: "DELETE" },
	);
}

export function getPinnedMessages(token: string, chatId: string) {
	return request<{ messages: Message[] }>(
		`/api/chats/${encodeURIComponent(chatId)}/pins`,
		token,
	);
}

export function createThread(token: string, chatId: string, messageId: string) {
	return request<{ thread: Thread }>(
		`/api/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/thread`,
		token,
		{ method: "POST" },
	);
}

export function getThreadMessages(
	token: string,
	chatId: string,
	threadId: string,
	limit?: number,
	before?: string,
) {
	const params = new URLSearchParams();
	if (limit !== undefined) params.set("limit", String(limit));
	if (before !== undefined) params.set("before", before);
	const qs = params.toString();

	return request<{ messages: Message[]; nextCursor?: string }>(
		`/api/chats/${encodeURIComponent(chatId)}/threads/${encodeURIComponent(threadId)}/messages${qs ? `?${qs}` : ""}`,
		token,
	);
}

export function getThreads(token: string, chatId: string) {
	return request<{ threads: Thread[] }>(
		`/api/chats/${encodeURIComponent(chatId)}/threads`,
		token,
	);
}

export function sendTyping(token: string, chatId: string, active: boolean) {
	return request<{ status: string }>(
		`/api/chats/${encodeURIComponent(chatId)}/typing`,
		token,
		{
			method: "POST",
			body: JSON.stringify({ active }),
		},
	);
}

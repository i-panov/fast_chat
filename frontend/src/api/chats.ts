import type {
	ChannelKeyEnvelope,
	ChannelKeyInfo,
	ChannelSearchResult,
	Chat,
	ChatInvite,
	CreateChatOptions,
	InvitePreview,
} from "../types/api.ts";
import { request } from "./client.ts";

export function createChat(token: string, opts: CreateChatOptions) {
	return request<{ chat: Chat }>("/api/chats", token, {
		method: "POST",
		body: JSON.stringify(opts),
	});
}

export function getChatInfo(token: string, chatId: string) {
	return request<{ chat: Chat }>(`/api/chats/${chatId}`, token);
}

export function updateChat(
	token: string,
	chatId: string,
	body: { name?: string; description?: string; username?: string },
) {
	return request<{ chat: Chat }>(`/api/chats/${chatId}`, token, {
		method: "PATCH",
		body: JSON.stringify(body),
	});
}

export function deleteChat(token: string, chatId: string) {
	return request<{ status: string }>(`/api/chats/${chatId}`, token, {
		method: "DELETE",
	});
}

export function pinChat(token: string, chatId: string) {
	return request<{ status: "pinned" }>(`/api/chats/${chatId}/pin`, token, {
		method: "PUT",
	});
}

export function unpinChat(token: string, chatId: string) {
	return request<{ status: "unpinned" }>(`/api/chats/${chatId}/pin`, token, {
		method: "DELETE",
	});
}

export function addChatMember(token: string, chatId: string, userId: string) {
	return request<{ chat: Chat }>(`/api/chats/${chatId}/members`, token, {
		method: "POST",
		body: JSON.stringify({ userId }),
	});
}

export function removeChatMember(
	token: string,
	chatId: string,
	userId: string,
) {
	return request<{ chat: Chat }>(
		`/api/chats/${chatId}/members/${userId}`,
		token,
		{
			method: "DELETE",
		},
	);
}

export function setMemberRole(
	token: string,
	chatId: string,
	userId: string,
	role: "admin" | "subscriber",
) {
	return request<{ chat: Chat }>(
		`/api/chats/${chatId}/members/${userId}`,
		token,
		{ method: "PATCH", body: JSON.stringify({ role }) },
	);
}

export function getChannelKeys(token: string, chatId: string) {
	return request<{ keys: ChannelKeyInfo[] }>(
		`/api/chats/${chatId}/channel-keys`,
		token,
	);
}

export interface PutChannelKeyParams {
	version: number;
	signPublicKey: string;
	boxPublicKey: string;
	envelopes: ChannelKeyEnvelope[];
	publisherKey: string;
	publisherIdentityKey: string;
	publisherIdentitySig: string;
}

export function putChannelKey(
	token: string,
	chatId: string,
	params: PutChannelKeyParams,
) {
	return request<{ status: string }>(
		`/api/chats/${chatId}/channel-keys`,
		token,
		{ method: "PUT", body: JSON.stringify(params) },
	);
}

export function uploadChatAvatar(
	token: string,
	chatId: string,
	fileId: string,
) {
	return request<{ chat: Chat }>(`/api/chats/${chatId}/avatar`, token, {
		method: "POST",
		body: JSON.stringify({ fileId }),
	});
}

export function previewInvite(token: string, authToken?: string) {
	return request<{ preview: InvitePreview }>(
		`/api/invites/${token}`,
		authToken,
	);
}

export function joinInvite(token: string, authToken: string) {
	return request<{ chat: Chat }>(`/api/invites/${token}`, authToken, {
		method: "POST",
	});
}

export function createInvite(
	authToken: string,
	chatId: string,
	body: { expiresInHours?: number; maxUses?: number },
) {
	return request<{ invite: ChatInvite }>(
		`/api/chats/${chatId}/invites`,
		authToken,
		{ method: "POST", body: JSON.stringify(body) },
	);
}

export function listInvites(authToken: string, chatId: string) {
	return request<{ invites: ChatInvite[] }>(
		`/api/chats/${chatId}/invites`,
		authToken,
	);
}

export function revokeInvite(authToken: string, chatId: string, token: string) {
	return request<{ status: string }>(
		`/api/chats/${chatId}/invites/${token}`,
		authToken,
		{ method: "DELETE" },
	);
}

export function searchChannels(authToken: string, q: string) {
	return request<{ channels: ChannelSearchResult[] }>(
		`/api/channels/search?q=${encodeURIComponent(q)}`,
		authToken,
	);
}

export function subscribeChannelByHandle(authToken: string, handle: string) {
	return request<{ chat: Chat }>(
		`/api/chats/by-username/${encodeURIComponent(handle)}/subscribe`,
		authToken,
		{ method: "POST" },
	);
}

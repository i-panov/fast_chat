import type {
	AppConfig,
	BlockedUser,
	ContactAlias,
	SyncResponse,
	User,
} from "../types/api.ts";
import { decodeBase64, encodeBase64 } from "../utils/base64.ts";
import { KEY_BACKUP_ENDPOINT, request } from "./client.ts";

export function getBlockedUsers(token: string) {
	return request<{ users: BlockedUser[] }>("/api/blocks", token);
}

export function blockUser(token: string, userId: string) {
	return request<{ users: BlockedUser[] }>(
		`/api/blocks/${encodeURIComponent(userId)}`,
		token,
		{ method: "POST" },
	);
}

export function unblockUser(token: string, userId: string) {
	return request<{ users: BlockedUser[] }>(
		`/api/blocks/${encodeURIComponent(userId)}`,
		token,
		{ method: "DELETE" },
	);
}

export function uploadUserAvatar(token: string, fileId: string) {
	return request<{ user: User }>("/api/users/avatar", token, {
		method: "POST",
		body: JSON.stringify({ fileId }),
	});
}

export function searchUsers(token: string, q: string) {
	return request<{ users: User[] }>(
		`/api/users/search?q=${encodeURIComponent(q)}`,
		token,
	);
}

export function getMyProfile(token: string, signal?: AbortSignal) {
	return request<{ user: User }>(
		"/api/users/me",
		token,
		signal === undefined ? undefined : { signal },
	);
}

export function updateProfile(token: string, displayName: string) {
	return request<{ user: User }>("/api/users/me", token, {
		method: "PATCH",
		body: JSON.stringify({ displayName }),
	});
}

export function pressBotCallback(
	token: string,
	chatId: string,
	messageId: string,
	data: string,
) {
	return request<{ ok: boolean; result: { callback_query_id: string } }>(
		`/api/bot-chats/${encodeURIComponent(chatId)}/callbacks`,
		token,
		{ method: "POST", body: JSON.stringify({ messageId, data }) },
	);
}

export function listContactAliases(token: string) {
	return request<{ aliases: ContactAlias[] }>("/api/users/me/aliases", token);
}

export function setContactAlias(
	token: string,
	contactId: string,
	ciphertext: string,
) {
	return request<{ alias: ContactAlias }>(
		`/api/users/me/aliases/${encodeURIComponent(contactId)}`,
		token,
		{ method: "PUT", body: JSON.stringify({ ciphertext }) },
	);
}

export function deleteContactAlias(token: string, contactId: string) {
	return request<{ aliases: ContactAlias[] }>(
		`/api/users/me/aliases/${encodeURIComponent(contactId)}`,
		token,
		{ method: "DELETE" },
	);
}

export function uploadPublicKey(
	token: string,
	publicKey: string,
	identityPublicKey: string,
	masterKeyVersion: number,
	keyIdentitySig?: string,
) {
	const canonical = encodeBase64(decodeBase64(publicKey));
	return request<{ status: string }>("/api/users/public-key", token, {
		method: "PUT",
		body: JSON.stringify({
			publicKey: canonical,
			identityPublicKey,
			masterKeyVersion,
			...(keyIdentitySig ? { keyIdentitySig } : {}),
		}),
	});
}

export function getPublicKey(token: string, userId: string) {
	return request<{
		publicKey: string;
		identityPublicKey: string;
		keyIdentityKey?: string;
		keyIdentitySig?: string;
		keyVersion?: string;
		masterKeyVersion: number;
	}>(`/api/users/${encodeURIComponent(userId)}/public-key`, token);
}

export function setKeyBackup(
	token: string,
	backup: string,
	masterKeyVersion: number,
) {
	return request<{ status: string }>(KEY_BACKUP_ENDPOINT, token, {
		method: "PUT",
		body: JSON.stringify({ backup, masterKeyVersion }),
	});
}

export function getKeyBackup(token: string) {
	return request<{ backup: string }>(KEY_BACKUP_ENDPOINT, token);
}

export function deleteKeyBackup(token: string, masterKeyVersion: number) {
	return request<{ status: string }>(
		`${KEY_BACKUP_ENDPOINT}?masterKeyVersion=${masterKeyVersion}`,
		token,
		{ method: "DELETE" },
	);
}

export function getConfig(signal?: AbortSignal) {
	return request<AppConfig>(
		"/api/config",
		undefined,
		signal === undefined ? undefined : { signal },
	);
}

export function getSync(
	token: string,
	since: string,
	signal?: AbortSignal,
	limit?: number,
	sinceId?: string,
): Promise<SyncResponse> {
	const params = new URLSearchParams({ since });
	if (limit !== undefined) params.set("limit", String(limit));
	if (sinceId !== undefined && sinceId !== "") params.set("sinceId", sinceId);
	return request<SyncResponse>(`/api/sync?${params.toString()}`, token, {
		signal,
	});
}

export function getVapidPublicKey() {
	return request<{ publicKey: string }>(
		"/api/push/vapid-public-key",
		undefined,
	);
}

export function subscribePush(
	token: string,
	endpoint: string,
	p256dh: string,
	auth: string,
	payloadSecret?: string,
) {
	return request<{ subscription: Record<string, unknown> }>(
		"/api/push/subscribe",
		token,
		{
			method: "POST",
			body: JSON.stringify({
				endpoint,
				p256dh,
				auth,
				...(payloadSecret ? { payloadSecret } : {}),
			}),
		},
	);
}

export function unsubscribePush(token: string, endpoint: string) {
	return request<{ status: string }>("/api/push/subscribe", token, {
		method: "DELETE",
		body: JSON.stringify({ endpoint }),
	});
}

export interface TestPushResult {
	subscriptions: number;
	delivered: number;
	errors?: string[];
}

export function sendTestPush(token: string) {
	return request<TestPushResult>("/api/push/test", token, {
		method: "POST",
	});
}

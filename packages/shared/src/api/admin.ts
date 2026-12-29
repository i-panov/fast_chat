import type { Message } from "../types/api.ts";
import { request } from "./client.ts";

// --- Administration -------------------------------------------------------

export interface AdminUser {
	id: string;
	username: string;
	email: string;
	displayName?: string;
	isBot: boolean;
	isAdmin: boolean;
	banned: boolean;
	online: boolean;
}

export interface AdminUserPage {
	users: AdminUser[];
	total: number;
	offset: number;
	limit: number;
}

export interface AdminChat {
	id: string;
	type: string;
	name: string;
	ownerId: string;
	botId?: string;
	createdAt: string;
	remoteServer?: string;
}

export interface AdminChatPage {
	chats: AdminChat[];
	total: number;
	offset: number;
	limit: number;
}

export interface AdminBot {
	id: string;
	username: string;
	displayName: string;
	ownerId: string;
	ownerUsername: string;
	encryptionMode: string;
	isActive: boolean;
	isMaster: boolean;
}

export interface AdminAuditEntry {
	id: string;
	actorId: string;
	action: string;
	targetType: string;
	targetId: string;
	detail?: string;
	createdAt: string;
}

function adminQuery(
	params: Record<string, string | number | undefined>,
): string {
	const search = new URLSearchParams();
	for (const [key, value] of Object.entries(params)) {
		if (value !== undefined && value !== "") search.set(key, String(value));
	}
	const encoded = search.toString();

	return encoded === "" ? "" : `?${encoded}`;
}

export function adminListUsers(
	token: string,
	query: string,
	offset: number,
): Promise<AdminUserPage> {
	return request<AdminUserPage>(
		// nosemgrep: javascript.lang.correctness.missing-template-string-indicator -- adminQuery returns "?..." or ""
		`/api/admin/users${adminQuery({ query, limit: 50, offset })}`,
		token,
	);
}

export function adminPatchUser(
	token: string,
	userId: string,
	patch: { isAdmin?: boolean; banned?: boolean },
): Promise<{ status: string }> {
	return request<{ status: string }>(
		`/api/admin/users/${encodeURIComponent(userId)}`,
		token,
		{ method: "PATCH", body: JSON.stringify(patch) },
	);
}

export function adminListChats(
	token: string,
	query: string,
	offset: number,
): Promise<AdminChatPage> {
	return request<AdminChatPage>(
		// nosemgrep: javascript.lang.correctness.missing-template-string-indicator -- adminQuery returns "?..." or ""
		`/api/admin/chats${adminQuery({ query, limit: 50, offset })}`,
		token,
	);
}

export function adminDeleteChat(
	token: string,
	chatId: string,
): Promise<{ status: string }> {
	return request<{ status: string }>(
		`/api/admin/chats/${encodeURIComponent(chatId)}`,
		token,
		{ method: "DELETE" },
	);
}

export function adminListMessages(
	token: string,
	chatId: string,
	before?: string,
): Promise<{ messages: Message[]; nextCursor?: string; hasMore: boolean }> {
	return request(
		// nosemgrep: javascript.lang.correctness.missing-template-string-indicator -- adminQuery returns "?..." or ""
		`/api/admin/chats/${encodeURIComponent(chatId)}/messages${adminQuery({ limit: 50, before })}`,
		token,
	);
}

export function adminDeleteMessage(
	token: string,
	chatId: string,
	messageId: string,
): Promise<{ status: string }> {
	return request<{ status: string }>(
		`/api/admin/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}`,
		token,
		{ method: "DELETE" },
	);
}

export function adminListBots(token: string): Promise<{ bots: AdminBot[] }> {
	return request<{ bots: AdminBot[] }>("/api/admin/bots", token);
}

export function adminPatchBot(
	token: string,
	botId: string,
	isActive: boolean,
): Promise<{ status: string }> {
	return request<{ status: string }>(
		`/api/admin/bots/${encodeURIComponent(botId)}`,
		token,
		{ method: "PATCH", body: JSON.stringify({ isActive }) },
	);
}

export function adminListFederationPeers(
	token: string,
): Promise<{ peers: string[] }> {
	return request<{ peers: string[] }>("/api/admin/federation/peers", token);
}

export interface FederationPolicy {
	mode: "open" | "allowlist" | "blocklist";
	allowlist: string;
	blocklist: string;
	updatedAt?: string;
}

export interface PeerKey {
	domain: string;
	publicKey: string;
	pinnedAt: string;
	rotatedAt?: string;
}

export interface ServerSettings {
	messageEditTTL: number;
	messageDeleteTTL: number;
	updatedAt?: string;
	updatedBy?: string;
}

export function adminGetServerSettings(
	token: string,
): Promise<{ settings: ServerSettings }> {
	return request<{ settings: ServerSettings }>("/api/admin/settings", token);
}

export function adminSetServerSettings(
	token: string,
	settings: Pick<ServerSettings, "messageEditTTL" | "messageDeleteTTL">,
): Promise<{ status: string }> {
	return request<{ status: string }>("/api/admin/settings", token, {
		method: "PUT",
		body: JSON.stringify({ settings }),
	});
}

export function adminGetFederationPolicy(
	token: string,
): Promise<{ policy: FederationPolicy }> {
	return request<{ policy: FederationPolicy }>(
		"/api/admin/federation/policy",
		token,
	);
}

export function adminSetFederationPolicy(
	token: string,
	policy: FederationPolicy,
): Promise<{ status: string }> {
	return request<{ status: string }>("/api/admin/federation/policy", token, {
		method: "PUT",
		body: JSON.stringify({ policy }),
	});
}

export function adminListPeerKeys(token: string): Promise<{ keys: PeerKey[] }> {
	return request<{ keys: PeerKey[] }>("/api/admin/federation/peer-keys", token);
}

export function adminRotatePeerKey(
	token: string,
	domain: string,
	publicKey: string,
): Promise<{ status: string }> {
	return request<{ status: string }>(
		`/api/admin/federation/peer-keys/${encodeURIComponent(domain)}`,
		token,
		{ method: "POST", body: JSON.stringify({ publicKey }) },
	);
}

export function adminDeletePeerKey(
	token: string,
	domain: string,
): Promise<{ status: string }> {
	return request<{ status: string }>(
		`/api/admin/federation/peer-keys/${encodeURIComponent(domain)}`,
		token,
		{ method: "DELETE" },
	);
}

export function adminListAudit(
	token: string,
): Promise<{ entries: AdminAuditEntry[] }> {
	return request<{ entries: AdminAuditEntry[] }>(
		"/api/admin/audit?limit=100",
		token,
	);
}

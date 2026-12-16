import { ApiError, getGroupCallKey, putGroupCallKey } from "../api/index.ts";
import { chatsRepo } from "../repositories.ts";
import type { GroupCallEnvelope, GroupCallKeyOwner } from "./groupCallKeys.ts";
import {
	generateGroupCallKey,
	nextGroupCallKeyVersion,
	openGroupCallKey,
} from "./groupCallKeys.ts";
import {
	accountOwner,
	keyBinding,
	sealForMembers,
} from "./groupCallSession.ts";

export interface GroupCallKeyTarget {
	setKey(version: number, key: Uint8Array): Promise<void> | void;
}

async function membersForChat(
	chatId: string,
	fallback: string[],
): Promise<string[]> {
	const chat = await chatsRepo.getById(chatId);
	return chat?.members.map((member) => member.id) ?? fallback;
}

function isStaleKeyError(error: unknown): boolean {
	if (error instanceof ApiError) return error.code === "group-call-key-stale";
	return (
		typeof error === "object" &&
		error !== null &&
		(error as { code?: unknown }).code === "group-call-key-stale"
	);
}

export async function adoptLatestGroupCallKey(params: {
	token: string;
	callId: string;
	owner: GroupCallKeyOwner;
	allowedSenders: readonly string[];
}): Promise<{ key: Uint8Array; version: number } | null> {
	const latest = await getGroupCallKey(params.token, params.callId);
	const key = await openGroupCallKey(
		latest.envelopes as GroupCallEnvelope[],
		params.owner,
		keyBinding(params.callId, latest.version),
		params.allowedSenders,
	);
	if (key === null) return null;
	return { key, version: latest.version };
}

// ensureGroupCallKey returns the active call key, opening the latest envelope
// for this account or publishing a fresh version when none exists yet.
export async function ensureGroupCallKey(params: {
	token: string;
	userId: string | undefined;
	callId: string;
	chatId: string;
	fallbackMemberIds: string[];
}): Promise<{ key: Uint8Array; version: number }> {
	const { token, userId, callId, chatId, fallbackMemberIds } = params;
	if (userId === undefined) throw new Error("noKeys");
	const owner = await accountOwner(userId);
	if (owner === null) throw new Error("noKeys");
	const members = await membersForChat(chatId, fallbackMemberIds);
	let latestVersion: number | undefined;
	try {
		const latest = await getGroupCallKey(token, callId);
		latestVersion = latest.version;
		const opened = await openGroupCallKey(
			latest.envelopes as GroupCallEnvelope[],
			owner,
			keyBinding(callId, latest.version),
			members,
		);
		if (opened !== null) return { key: opened, version: latest.version };
	} catch (err) {
		if (!(err instanceof ApiError && err.status === 404)) throw err;
	}

	const version = nextGroupCallKeyVersion(latestVersion);
	const key = await generateGroupCallKey();
	const envelopes = await sealForMembers(
		token,
		key,
		members,
		owner,
		keyBinding(callId, version),
	);
	try {
		await putGroupCallKey(token, callId, version, envelopes);
	} catch (err) {
		if (isStaleKeyError(err)) {
			const adopted = await adoptLatestGroupCallKey({
				token,
				callId,
				owner,
				allowedSenders: members,
			});
			if (adopted !== null) return adopted;
		}
		throw err;
	}
	return { key, version };
}

// publishNextGroupCallKey publishes a new key version and applies it to the
// room. On a stale version race it adopts the winning envelope instead.
export async function publishNextGroupCallKey(params: {
	token: string | undefined;
	userId: string | undefined;
	callId: string;
	chatId: string;
	fallbackMemberIds: string[];
	getTarget: () => GroupCallKeyTarget | null;
}): Promise<number | null> {
	const { token, userId, callId, chatId, fallbackMemberIds, getTarget } =
		params;
	if (token === undefined || userId === undefined) return null;
	const owner = await accountOwner(userId);
	if (owner === null) return null;
	let latestVersion: number | undefined;
	try {
		const latest = await getGroupCallKey(token, callId);
		latestVersion = latest.version;
	} catch {
		// No previous version.
	}
	const members = await membersForChat(chatId, fallbackMemberIds);
	const version = nextGroupCallKeyVersion(latestVersion);
	const key = await generateGroupCallKey();
	const envelopes = await sealForMembers(
		token,
		key,
		members,
		owner,
		keyBinding(callId, version),
	);
	try {
		await putGroupCallKey(token, callId, version, envelopes);
	} catch (err) {
		if (isStaleKeyError(err)) {
			const adopted = await adoptLatestGroupCallKey({
				token,
				callId,
				owner,
				allowedSenders: fallbackMemberIds,
			});
			if (adopted !== null) {
				await getTarget()?.setKey(adopted.version, adopted.key);
				return adopted.version;
			}
		}
		throw err;
	}
	await getTarget()?.setKey(version, key);
	return version;
}

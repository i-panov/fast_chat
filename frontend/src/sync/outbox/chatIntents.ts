// Honest-UX intents (task B1): createChat (group/private) and group-avatar
// upload cannot go through the outbox — the server mints the chat id, and an
// avatar needs a fresh file upload first. Offline these actions are disabled
// with an explanation, the intent is stored in metaRepo, and the next online
// sync tick replays it BEFORE the outbox drains (see syncEngine).
import { createChat, uploadChatAvatar, uploadFile } from "../../api.ts";
import { chatsRepo } from "../../db/chatsRepo.ts";
import { getActiveAccountKey } from "../../db/init.ts";
import { metaRepo } from "../../db/metaRepo.ts";
import { pendingBlobsRepo } from "../../db/pendingBlobsRepo.ts";
import i18n from "../../i18n.ts";
import { emitNotification } from "../../utils/notify.ts";
import { isTransient, isUnauthorized } from "./outboxPolicy.ts";

const INTENTS_KEY = "pendingChatIntents";

export interface CreateGroupIntent {
	intentId: string;
	kind: "createGroup";
	name: string;
	memberIds: string[];
	createdAt: string;
}

export interface CreatePrivateIntent {
	intentId: string;
	kind: "createPrivate";
	withUserId: string;
	withUserIsBot?: boolean;
	createdAt: string;
}

export interface AvatarIntent {
	intentId: string;
	kind: "avatar";
	chatId: string;
	blobId: string;
	fileName: string;
	mimeType: string;
	createdAt: string;
}

export type PendingChatIntent =
	| CreateGroupIntent
	| CreatePrivateIntent
	| AvatarIntent;

// NewPendingChatIntent is what call sites queue: the store assigns intentId
// (Omit does not distribute over the union, so the union is spelled out).
export type NewPendingChatIntent =
	| Omit<CreateGroupIntent, "intentId">
	| Omit<CreatePrivateIntent, "intentId">
	| Omit<AvatarIntent, "intentId">;

function ensureIntentAccount(accountKey: string | null): void {
	if (getActiveAccountKey() !== accountKey) {
		throw new Error("sync account changed");
	}
}

export async function listChatIntents(): Promise<PendingChatIntent[]> {
	const value = await metaRepo.get(INTENTS_KEY);
	return Array.isArray(value) ? (value as PendingChatIntent[]) : [];
}

// avatarIntentChatIds feeds the delta guard: while an avatar intent waits,
// the local avatarUrl (unchanged — honest-UX writes nothing optimistically)
// must not be clobbered by a stale snapshot.
export async function avatarIntentChatIds(): Promise<Set<string>> {
	const intents = await listChatIntents();
	return new Set(
		intents.filter((i) => i.kind === "avatar").map((i) => i.chatId),
	);
}

export async function queueChatIntent(
	intent: NewPendingChatIntent,
): Promise<void> {
	const intents = await listChatIntents();
	// The id keys removal: metaRepo returns structured clones, so object
	// identity never survives a read and cannot be used for matching.
	const stored = { ...intent, intentId: crypto.randomUUID() };
	await metaRepo.set(INTENTS_KEY, [...intents, stored]);
}

async function removeIntent(intentId: string): Promise<void> {
	const intents = await listChatIntents();
	await metaRepo.set(
		INTENTS_KEY,
		intents.filter((i) => i.intentId !== intentId),
	);
}

// dropIntentsForChat removes queued avatar intents of a chat that is being
// deleted (delete-wins): replaying an avatar onto a deleted chat would
// resurrect confusion. Only avatar intents carry a chatId (create intents
// are server-minted and have none yet), and their staged blobs die with
// them, mirroring dropFailedIntent.
export async function dropIntentsForChat(chatId: string): Promise<void> {
	const intents = await listChatIntents();
	const dropped = intents.filter(
		(i) => i.kind === "avatar" && i.chatId === chatId,
	);
	if (dropped.length === 0) return;
	await metaRepo.set(
		INTENTS_KEY,
		intents.filter((i) => !dropped.includes(i)),
	);
	for (const intent of dropped) {
		if (intent.kind === "avatar") {
			await pendingBlobsRepo.delete(intent.blobId);
		}
	}
}

// replayPendingChatIntents runs at the head of a sync tick, before the
// outbox drains. A transient failure throws so the tick backs off and the
// intent stays queued; a terminal refusal drops the intent with a toast.
export async function replayPendingChatIntents(
	token: string,
	accountKey: string | null,
): Promise<void> {
	const intents = await listChatIntents();
	for (const intent of intents) {
		ensureIntentAccount(accountKey);
		try {
			await replayIntent(token, intent, accountKey);
		} catch (err) {
			if (isUnauthorized(err)) throw err;
			if (isTransient(err)) throw err;
			ensureIntentAccount(accountKey);
			await dropFailedIntent(intent);
			emitNotification(i18n.t("chat.intentFailed"));
		}
	}
}

async function replayIntent(
	token: string,
	intent: PendingChatIntent,
	accountKey: string | null,
): Promise<void> {
	switch (intent.kind) {
		case "createGroup": {
			const { chat } = await createChat(token, {
				type: "group",
				name: intent.name,
				memberIds: intent.memberIds,
			});
			ensureIntentAccount(accountKey);
			await chatsRepo.upsert(chat);
			await removeIntent(intent.intentId);
			return;
		}
		case "createPrivate": {
			const { chat } = await createChat(token, {
				type: "private",
				withUserId: intent.withUserId,
				withUserIsBot: intent.withUserIsBot,
			});
			ensureIntentAccount(accountKey);
			await chatsRepo.upsert(chat);
			await removeIntent(intent.intentId);
			return;
		}
		case "avatar": {
			await replayAvatar(token, intent, accountKey);
			return;
		}
	}
}

// replayAvatar re-uploads the staged blob and attaches it. The upload is
// fresh (not deduped by a persisted file id): the blob was staged offline
// and never reached the server, so there is nothing to resume.
async function replayAvatar(
	token: string,
	intent: AvatarIntent,
	accountKey: string | null,
): Promise<void> {
	const staged = await pendingBlobsRepo.get(intent.blobId);
	if (staged === undefined) {
		await removeIntent(intent.intentId);
		return;
	}
	const file = new File([staged.blob], intent.fileName, {
		type: intent.mimeType,
	});
	const { file: uploaded } = await uploadFile(token, file);
	const { chat } = await uploadChatAvatar(token, intent.chatId, uploaded.id);
	ensureIntentAccount(accountKey);
	await chatsRepo.upsert(chat);
	await pendingBlobsRepo.delete(intent.blobId);
	await removeIntent(intent.intentId);
}

async function dropFailedIntent(intent: PendingChatIntent): Promise<void> {
	if (intent.kind === "avatar") {
		await pendingBlobsRepo.delete(intent.blobId);
	}
	await removeIntent(intent.intentId);
}

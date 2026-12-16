import { createChat, uploadChatAvatar, uploadFile } from "../api/index.ts";
import { chatsRepo, outboxRepo, pendingBlobsRepo } from "../repositories.ts";
import { getCrypto, getNetwork } from "../runtime.ts";
import {
	dropIntentsForChat,
	queueChatIntent,
} from "../sync/outbox/chatIntents.ts";
import { purgeSupersededChatOps } from "../sync/outbox/outboxChatOps.ts";
import { scheduleSync } from "../sync/syncEngine.ts";
import type { Chat, MemberInfo } from "../types/api.ts";

export const PENDING_INTENT_TOAST = "chat.pendingIntentQueued";

export function isOffline(): boolean {
	return !getNetwork().isOnline();
}

function nowIso(): string {
	return new Date().toISOString();
}

// resolveMemberInfo fills an optimistic roster entry from any chat that
// already knows the user. Offline the picker only yields an id; showing the
// raw id until the delta corrects it would be worse than reusing a known
// nick, and a match is near-certain (the member was picked from search).
export async function resolveMemberInfo(userId: string): Promise<MemberInfo> {
	const chats = await chatsRepo.getAll();
	for (const chat of chats) {
		const known = chat.members.find((m) => m.id === userId);
		if (known !== undefined) return { ...known };
	}
	return { id: userId, nick: userId };
}

// queueRenameOffline applies the optimistic name and queues the op. The
// previous name lets the drain revert the row on a terminal refusal.
export async function queueRenameOffline(
	chatId: string,
	name: string,
): Promise<void> {
	const local = await chatsRepo.getById(chatId);
	await chatsRepo.setName(chatId, name);
	await outboxRepo.enqueue({
		kind: "chatRename",
		opId: getCrypto().randomUUID(),
		chatId,
		name,
		previousName: local?.name,
		createdAt: nowIso(),
		attempts: 0,
	});
	scheduleSync();
}

// queueMemberChangeOffline applies the optimistic roster and queues the op.
// A redundant add (or a remove of an absent member) is kept: the server
// treats both as a success, so replay converges without a pre-check.
export async function queueMemberChangeOffline(
	chatId: string,
	userId: string,
	add: boolean,
): Promise<void> {
	const local = await chatsRepo.getById(chatId);
	if (local !== undefined) {
		const next = add
			? local.members.some((m) => m.id === userId)
				? local.members
				: [...local.members, await resolveMemberInfo(userId)]
			: local.members.filter((m) => m.id !== userId);
		await chatsRepo.setMembers(chatId, next);
	}
	await outboxRepo.enqueue({
		kind: add ? "chatMemberAdd" : "chatMemberRemove",
		opId: getCrypto().randomUUID(),
		chatId,
		userId,
		createdAt: nowIso(),
		attempts: 0,
	});
	scheduleSync();
}

// queueDeleteOffline records the delete behind delete-wins coalescing: any
// queued rename/member/pin of the chat (or a staged avatar) must not replay
// onto a chat about to disappear.
export async function queueDeleteOffline(chatId: string): Promise<void> {
	await purgeSupersededChatOps(chatId);
	await dropIntentsForChat(chatId);
	await outboxRepo.enqueue({
		kind: "chatDelete",
		opId: getCrypto().randomUUID(),
		chatId,
		createdAt: nowIso(),
		attempts: 0,
	});
	scheduleSync();
}

// createGroupOrQueue runs the online create or stores the honest-UX intent.
// createChat is honest-UX: the server mints the id, so there is no local
// key to reconcile an outbox op against. Offline the intent waits in
// metaRepo and replays on the next online tick.
export async function createGroupOrQueue(
	token: string,
	name: string,
	memberIds: string[],
): Promise<{ chat: Chat } | { queued: true }> {
	if (isOffline()) {
		await queueChatIntent({
			kind: "createGroup",
			name,
			memberIds,
			createdAt: nowIso(),
		});
		return { queued: true };
	}
	const { chat } = await createChat(token, {
		type: "group",
		name,
		memberIds,
	});
	await chatsRepo.upsert(chat);
	return { chat };
}

// uploadAvatarOrStage attaches the avatar online or stages the blob behind
// an intent offline. The file must reach the server before it can be
// attached, so offline the blob waits and replays on the next online tick.
export async function uploadAvatarOrStage(
	token: string,
	chatId: string,
	file: File,
): Promise<{ chat: Chat } | { queued: true }> {
	if (isOffline()) {
		await stageAvatarOffline(chatId, file);
		return { queued: true };
	}
	const { file: uploaded } = await uploadFile(token, file);
	const { chat } = await uploadChatAvatar(token, chatId, uploaded.id);
	return { chat };
}
export async function stageAvatarOffline(
	chatId: string,
	file: File,
): Promise<void> {
	const blobId = getCrypto().randomUUID();
	// Intent first: the orphan sweep snapshots pending blob keys before it
	// reads pendingChatIntents, so an intent written before its blob is always
	// visible when the blob key appears in that snapshot.
	await queueChatIntent({
		kind: "avatar",
		chatId,
		blobId,
		fileName: file.name,
		mimeType: file.type,
		createdAt: nowIso(),
	});
	await pendingBlobsRepo.put({
		id: blobId,
		blob: file,
		name: file.name,
		mimeType: file.type,
		size: file.size,
	});
	scheduleSync();
}

// closeAndDeselect closes the settings panel and clears the selection when
// it pointed at the left/deleted chat. Shared by the offline and online
// leave/delete paths.
export function closeAndDeselect(
	chatId: string,
	activeChatId: string | null,
	selectChat: (chatId: string | null) => void,
	closeGroupSettings: () => void,
): void {
	closeGroupSettings();
	if (activeChatId === chatId) {
		selectChat(null);
	}
}

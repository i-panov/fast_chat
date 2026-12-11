// Queue runners for chat-management ops (task B1): chat pin, rename,
// member add/remove, chat delete and thread create. Split out of
// ./outboxOps.ts so neither file breaches the size budget; runOp delegates
// to the runChat* functions here.
import {
	addChatMember,
	createThread,
	deleteChat,
	getThreads,
	pinChat,
	removeChatMember,
	unpinChat,
	updateChat,
} from "../../api.ts";
import { chatsRepo } from "../../db/chatsRepo.ts";
import { getActiveAccountKey } from "../../db/init.ts";
import { outboxRepo } from "../../db/outboxRepo.ts";
import type {
	OutboxOp,
	OutboxOpChatDelete,
	OutboxOpChatMemberAdd,
	OutboxOpChatMemberRemove,
	OutboxOpChatPin,
	OutboxOpChatRename,
	OutboxOpThreadCreate,
} from "../../db/schema.ts";
import { threadsRepo } from "../../db/threadsRepo.ts";
import i18n from "../../i18n.ts";

import { emitNotification } from "../../utils/notify.ts";
import { type ChatDisposition, classifyChatError } from "./outboxPolicy.ts";

function ensureChatAccount(accountKey: string | null): void {
	if (getActiveAccountKey() !== accountKey) {
		throw new Error("sync account changed");
	}
}

const PIN_LIMIT_RE = /too many pinned/i;
const HTTP_404_RE = /http 404\b/i;
const HTTP_409_RE = /http 409\b/i;

// REQUEST_FAILED_KEY is the generic refusal toast for terminally rejected
// management ops (the pin limit keeps its dedicated message in revertChatPin).
const REQUEST_FAILED_KEY = "error.requestFailed";
const TERMINAL_DROP: ChatDisposition = "terminal-drop";

// The drain runs before the pull in a tick, so a chat deleted elsewhere may
// still have a local row with queued ops. When the row itself is already
// gone the tombstone won: drop the op instead of resurrecting the chat.
async function chatGoneLocally(chatId: string, opId: string): Promise<boolean> {
	const chat = await chatsRepo.getById(chatId);
	if (chat !== undefined) return false;
	await outboxRepo.remove(opId);
	return true;
}

// delete-wins coalescing: a queued delete of chat X makes earlier queued
// rename/member/pin intents for X redundant. The chat row (and with it every
// op of the chat) is purged by chatsRepo.removeMany once the delete lands or
// the tombstone arrives; this only drops the management ops up front so the
// drain does not replay a rename onto a chat about to disappear.
export async function purgeSupersededChatOps(
	chatId: string,
	keepOpId?: string,
): Promise<void> {
	const ops = await outboxRepo.list();
	for (const op of ops) {
		if (op.opId === keepOpId) continue;
		if (op.chatId !== chatId) continue;
		if (
			op.kind === "chatRename" ||
			op.kind === "chatMemberAdd" ||
			op.kind === "chatMemberRemove" ||
			op.kind === "chatPin"
		) {
			await outboxRepo.remove(op.opId);
		}
	}
}

export async function runChatOp(
	op: OutboxOp,
	token: string,
	accountKey: string | null,
): Promise<void> {
	switch (op.kind) {
		case "chatPin":
			await runChatPin(op, token, accountKey);
			return;
		case "chatRename":
			await runChatRename(op, token, accountKey);
			return;
		case "chatMemberAdd":
			await runChatMemberAdd(op, token, accountKey);
			return;
		case "chatMemberRemove":
			await runChatMemberRemove(op, token, accountKey);
			return;
		case "chatDelete":
			await runChatDelete(op, token, accountKey);
			return;
		case "threadCreate":
			await runThreadCreate(op, token, accountKey);
			return;
		default:
			return;
	}
}

async function runChatPin(
	op: OutboxOpChatPin,
	token: string,
	accountKey: string | null,
): Promise<void> {
	if (await chatGoneLocally(op.chatId, op.opId)) return;
	try {
		if (op.pinned) await pinChat(token, op.chatId);
		else await unpinChat(token, op.chatId);
	} catch (err) {
		const disposition = classifyChatError(err);
		if (disposition === "rethrow") throw err;
		await revertChatPin(op, accountKey, err);
		return;
	}
	ensureChatAccount(accountKey);
	await outboxRepo.remove(op.opId);
}

// revertChatPin restores the optimistic pin and drops the op. A 400 naming
// the pin limit keeps its dedicated toast; any other refusal reuses the
// generic pin failure the online path shows.
async function revertChatPin(
	op: OutboxOpChatPin,
	accountKey: string | null,
	err: unknown,
): Promise<void> {
	ensureChatAccount(accountKey);
	await chatsRepo.setPinnedAt(op.chatId, op.previousPinnedAt);
	await outboxRepo.remove(op.opId);
	const limited = err instanceof Error && PIN_LIMIT_RE.test(err.message);
	emitNotification(i18n.t(limited ? "chat.pinLimitReached" : "chat.pinFailed"));
}

async function runChatRename(
	op: OutboxOpChatRename,
	token: string,
	accountKey: string | null,
): Promise<void> {
	if (await chatGoneLocally(op.chatId, op.opId)) return;
	try {
		await updateChat(token, op.chatId, { name: op.name });
	} catch (err) {
		const disposition = classifyChatError(err);
		if (disposition === "rethrow") throw err;
		ensureChatAccount(accountKey);
		if (op.previousName !== undefined) {
			await chatsRepo.setName(op.chatId, op.previousName);
		}
		await outboxRepo.remove(op.opId);
		if (disposition === TERMINAL_DROP) {
			emitNotification(i18n.t(REQUEST_FAILED_KEY));
		}
		return;
	}
	ensureChatAccount(accountKey);
	await outboxRepo.remove(op.opId);
}

async function runChatMemberAdd(
	op: OutboxOpChatMemberAdd,
	token: string,
	accountKey: string | null,
): Promise<void> {
	if (await chatGoneLocally(op.chatId, op.opId)) return;
	try {
		// Replays to a no-op when the member is already in: the server
		// treats a redundant add as success.
		await addChatMember(token, op.chatId, op.userId);
	} catch (err) {
		const disposition = classifyChatError(err);
		if (disposition === "rethrow") throw err;
		ensureChatAccount(accountKey);
		await outboxRepo.remove(op.opId);
		if (disposition === TERMINAL_DROP) {
			emitNotification(i18n.t(REQUEST_FAILED_KEY));
		}
		return;
	}
	ensureChatAccount(accountKey);
	await outboxRepo.remove(op.opId);
}

async function runChatMemberRemove(
	op: OutboxOpChatMemberRemove,
	token: string,
	accountKey: string | null,
): Promise<void> {
	if (await chatGoneLocally(op.chatId, op.opId)) return;
	try {
		await removeChatMember(token, op.chatId, op.userId);
	} catch (err) {
		const disposition = classifyChatError(err);
		if (disposition === "rethrow") throw err;
		// A 404 means the user is already out (or the chat is gone): the
		// optimistic row already shows them gone, so both dispositions just
		// drop the op. The next delta overwrites members with server truth
		// once the terminal op is gone and the delta guard lifts.
		ensureChatAccount(accountKey);
		await outboxRepo.remove(op.opId);
		if (disposition === TERMINAL_DROP) {
			emitNotification(i18n.t(REQUEST_FAILED_KEY));
		}
		return;
	}
	ensureChatAccount(accountKey);
	await outboxRepo.remove(op.opId);
}

async function runChatDelete(
	op: OutboxOpChatDelete,
	token: string,
	accountKey: string | null,
): Promise<void> {
	if (await chatGoneLocally(op.chatId, op.opId)) return;
	// A delete queued after management ops supersedes them even if it was
	// enqueued from another tab without the enqueue-time purge.
	await purgeSupersededChatOps(op.chatId, op.opId);
	try {
		await deleteChat(token, op.chatId);
	} catch (err) {
		const disposition = classifyChatError(err);
		if (disposition === "rethrow") throw err;
		ensureChatAccount(accountKey);
		if (disposition === "success-drop") {
			// 404: the chat is already gone server-side — converge locally
			// now instead of waiting for the tombstone (mirror runDelete).
			// 403: the server refused, but the verdict treats it as a drop;
			// the row stays so a chat we cannot delete does not vanish.
			const gone = err instanceof Error && HTTP_404_RE.test(err.message);
			if (gone) await chatsRepo.remove(op.chatId);
		}
		await outboxRepo.remove(op.opId);
		return;
	}
	ensureChatAccount(accountKey);
	await chatsRepo.remove(op.chatId);
	await outboxRepo.remove(op.opId);
}

async function runThreadCreate(
	op: OutboxOpThreadCreate,
	token: string,
	accountKey: string | null,
): Promise<void> {
	// The parent message lives in the chat: a locally deleted chat means the
	// thread can never be created. Drop the op and the optimistic row so the
	// "N replies" link does not point at a thread that will never exist.
	if (await chatGoneLocally(op.chatId, op.opId)) {
		await threadsRepo.remove(op.parentMessageId);
		return;
	}
	try {
		const { thread } = await createThread(token, op.chatId, op.parentMessageId);
		ensureChatAccount(accountKey);
		await threadsRepo.upsert(thread);
		await outboxRepo.remove(op.opId);
	} catch (err) {
		await adoptOrDropThread(op, token, accountKey, err);
	}
}

// adoptOrDropThread resolves a failed threadCreate: a 409 means the thread
// already exists (a retry, or another device won the race) and the op
// adopts the server row; a 404 means the parent message was deleted and the
// optimistic row is removed. Anything else is transient and rethrows.
async function adoptOrDropThread(
	op: OutboxOpThreadCreate,
	token: string,
	accountKey: string | null,
	err: unknown,
): Promise<void> {
	const conflict = err instanceof Error && HTTP_409_RE.test(err.message);
	if (conflict) {
		const { threads } = await getThreads(token, op.chatId);
		ensureChatAccount(accountKey);
		const existing = threads.find(
			(t) => t.parentMessageId === op.parentMessageId,
		);
		if (existing !== undefined) {
			await threadsRepo.upsert(existing);
		}
		await outboxRepo.remove(op.opId);
		return;
	}
	const disposition = classifyChatError(err);
	if (disposition === "rethrow") throw err;
	ensureChatAccount(accountKey);
	if (disposition === "success-drop") {
		await threadsRepo.remove(op.parentMessageId);
	}
	await outboxRepo.remove(op.opId);
}

// failChatOp drops a chat/thread op the drain refused to replay. It only
// runs for errors the runners did not classify (unexpected statuses): the
// known 404/400/403 paths already reverted and removed the op above. The
// optimistic row stays — the next delta overwrites it with server truth
// once the op is gone and the delta guard lifts — except the chat pin,
// whose revert is local-only state the delta never repairs.
export async function failChatOp(op: OutboxOp): Promise<void> {
	if (op.kind === "chatPin") {
		await chatsRepo.setPinnedAt(op.chatId, op.previousPinnedAt);
	}
	if (op.kind === "chatRename" && op.previousName !== undefined) {
		await chatsRepo.setName(op.chatId, op.previousName);
	}
	if (
		op.kind === "chatPin" ||
		op.kind === "chatRename" ||
		op.kind === "chatMemberAdd" ||
		op.kind === "chatMemberRemove" ||
		op.kind === "chatDelete" ||
		op.kind === "threadCreate"
	) {
		await outboxRepo.remove(op.opId);
	}
}

import { getSync } from "../api/index.ts";
import {
	chatsRepo,
	messagesRepo,
	outboxRepo,
	pendingBlobsRepo,
	threadMessagesRepo,
	threadsRepo,
} from "../repositories.ts";
import { getActiveAccountKey } from "../storage.ts";
import type {
	Message,
	ReactionUpdate,
	ReadUpdate,
	SyncResponse,
} from "../types/api.ts";
import type { OutboxOp, OutboxOpPin } from "../types/storage.ts";
import { replaceContactAliasCache } from "./contactAliasCache.ts";
import { applyReactionsState, applyReadState } from "./messageStateMerges.ts";
import { avatarIntentChatIds } from "./outbox/chatIntents.ts";
import {
	isLocallyTombstoned,
	markLocalTombstone,
} from "./outbox/tombstones.ts";

const DEFAULT_SINCE = "1970-01-01T00:00:00.000Z";

type EnsureAccount = () => void;

// Each repository resolves the active database at call time. Checking before
// every store call keeps a long apply from starting a write after an account
// switch and placing one account's rows in another account's cache.
function accountGuard(expected: string | null): EnsureAccount {
	return () => {
		if (getActiveAccountKey() !== expected) {
			throw new Error("sync account changed");
		}
	};
}

// applyDelta folds a /api/sync response into the local IDB cache.
// It implements LWW conflict resolution: when the server reports a
// message edited at a later timestamp than the user's local queued
// edit, the local outbox op is dropped; otherwise the local edit
// will be replayed over the server copy on the next outbox tick.
export async function applyDelta(
	delta: SyncResponse,
	accountKey: string | null = getActiveAccountKey(),
): Promise<void> {
	const ensure = accountGuard(accountKey);
	const outbox = await outboxRepo.list();
	ensure();

	const chats = delta.chats ?? [];
	const deletedChats = delta.deletedChats ?? [];
	const messages = delta.messages ?? [];
	const threadMessages = delta.threadMessages ?? [];
	const deletedMessages = delta.deletedMessages ?? [];
	const reactionUpdates = delta.reactionUpdates ?? [];
	const readUpdates = delta.readUpdates ?? [];

	if (Array.isArray(delta.contactAliases)) {
		ensure();
		await replaceContactAliasCache(delta.contactAliases);
	}

	// The removals are applied before the chat list: a member who left a
	// group and came back is in the list again, and the chat must survive the
	// tombstone of the earlier removal.
	if (deletedChats.length > 0) {
		ensure();
		await chatsRepo.removeMany(deletedChats.map((d) => d.chatId));
	}

	if (chats.length > 0) {
		ensure();
		// A pin or unpin still queued locally must survive the server snapshot:
		// the delta was built before the op was delivered and would otherwise
		// revert the optimistic list.
		const pendingPinChats = new Set(
			outbox.filter((op) => op.kind === "pin").map((op) => op.chatId),
		);
		// A queued rename/member change (or a pending avatar intent, which
		// writes nothing optimistically) keeps the local fields for the same
		// reason: the snapshot predates the queued op. The chat-level pin
		// op joins the set too — it carries the same hazard for pinnedAt.
		const pendingChatFieldChats = new Set(
			outbox
				.filter(
					(op) =>
						op.kind === "chatRename" ||
						op.kind === "chatMemberAdd" ||
						op.kind === "chatMemberRemove" ||
						op.kind === "chatPin",
				)
				.map((op) => op.chatId),
		);
		const pendingAvatarChats = await avatarIntentChatIds();
		let chatsToStore = chats;
		const guarded =
			pendingPinChats.size > 0 ||
			pendingChatFieldChats.size > 0 ||
			pendingAvatarChats.size > 0;
		if (guarded) {
			chatsToStore = await Promise.all(
				chats.map(async (chat) => {
					const keepPins = pendingPinChats.has(chat.id);
					const keepFields = pendingChatFieldChats.has(chat.id);
					const keepAvatar = pendingAvatarChats.has(chat.id);
					if (!keepPins && !keepFields && !keepAvatar) return chat;
					const local = await chatsRepo.getById(chat.id);
					if (local === undefined) return chat;
					return {
						...chat,
						pinnedMessageIds: keepPins
							? local.pinnedMessageIds
							: chat.pinnedMessageIds,
						// A queued rename keeps the optimistic name; a queued
						// member change keeps the optimistic roster. Both set
						// the same bit because either op means the local row
						// is newer than the snapshot for these fields.
						name: keepFields ? local.name : chat.name,
						members: keepFields ? local.members : chat.members,
						pinnedAt: keepFields ? local.pinnedAt : chat.pinnedAt,
						avatarUrl: keepAvatar ? local.avatarUrl : chat.avatarUrl,
					};
				}),
			);
		}
		await chatsRepo.upsertMany(chatsToStore);
	}

	if (delta.onlineStatus) {
		for (const [userId, online] of Object.entries(delta.onlineStatus)) {
			ensure();
			await chatsRepo.updateMemberStatus(userId, online);
		}
	}

	// A reaction still queued locally must survive the server snapshot:
	// the delta was built before the op was delivered and would otherwise
	// revert the optimistic aggregate. The message/thread paths below keep
	// the local reactions for these ids; the op replays on the next outbox
	// tick and the following delta brings the converged aggregate.
	const pendingReactionIds = new Set(
		outbox.filter((op) => op.kind === "reaction").map((op) => op.messageId),
	);
	await applyMessages(messages, outbox, pendingReactionIds, ensure);

	// The messages of the threads go into their own store: the chat feed
	// holds the top-level messages only. Thread records get the same
	// queued/failed guard and LWW resolution as top-level messages so a
	// parallel send in a thread is not clobbered by the delta.
	await applyThreadMessages(threadMessages, outbox, pendingReactionIds, ensure);

	await applyDeletions(deletedMessages, outbox, ensure);

	// Reaction aggregates and read receipts ride the delta so an offline
	// gap converges without depending on the SSE stream. They run after
	// the deletions: the tombstone wins, and updates for deleted rows are
	// skipped instead of reviving them.
	await applyReactionUpdates(reactionUpdates, pendingReactionIds, ensure);
	await applyReadUpdates(readUpdates, ensure);
}

// serverEditWins decides whether a server snapshot supersedes a queued local
// edit. When the op recorded the server editedAt it was based on, any other
// server editedAt means a different (newer) edit regardless of clock skew.
function serverEditWins(
	editOp: { clientEditedAt: string; baseEditedAt?: string },
	msg: Message,
): boolean {
	if (editOp.baseEditedAt !== undefined) {
		return msg.editedAt !== undefined && msg.editedAt !== editOp.baseEditedAt;
	}
	const serverEditedAt =
		msg.editedAt === undefined ? Number.NaN : new Date(msg.editedAt).getTime();
	const localEditedAt = new Date(editOp.clientEditedAt).getTime();
	return (
		!Number.isNaN(serverEditedAt) &&
		!Number.isNaN(localEditedAt) &&
		serverEditedAt > localEditedAt
	);
}

// applyMessages stores the chat messages of the delta, resolving the
// conflicts with the local outbox.
async function applyMessages(
	messages: Message[],
	outbox: OutboxOp[],
	pendingReactionIds: Set<string>,
	ensure: EnsureAccount,
): Promise<void> {
	if (messages.length === 0) return;

	const stored: Message[] = [];

	for (const original of messages) {
		ensure();
		if (
			original === null ||
			typeof original !== "object" ||
			typeof original.id !== "string" ||
			original.id === "" ||
			typeof original.chatId !== "string" ||
			original.chatId === ""
		) {
			console.warn("skipped malformed delta message", original);
			continue;
		}
		try {
			const local = await messagesRepo.getById(original.chatId, original.id);

			// If we have a queued send-op for this id, keep the local
			// copy (which contains our pending file references) and
			// let the outbox finish uploading/inserting. The server
			// will then resend the canonical record with status sent.
			if (local?.status === "queued" || local?.status === "failed") {
				continue;
			}

			// A queued reaction keeps the optimistic aggregate: the server copy
			// predates the queued op, and storing it would revert the emoji the
			// user just tapped until the replay lands.
			const msg =
				pendingReactionIds.has(original.id) && local?.reactions !== undefined
					? { ...original, reactions: local.reactions }
					: original;

			// LWW: if a queued edit was beaten by a fresher server
			// edit, drop the local outbox op and accept the server
			// record. Otherwise the local row stays for replay: a server copy
			// without a (newer) editedAt predates our edit, and overwriting it
			// would lose the edit if the replay later fails.
			const editOp = outbox.find(
				(o) => o.kind === "edit" && o.messageId === msg.id,
			);
			if (editOp !== undefined && editOp.kind === "edit") {
				if (serverEditWins(editOp, msg)) {
					await outboxRepo.remove(editOp.opId);
					if (editOp.pendingFileClientIds.length > 0) {
						await pendingBlobsRepo.deleteMany(editOp.pendingFileClientIds);
					}
				} else {
					// The local edit is newer (or the timestamps are not
					// comparable): keep the outbox op for replay and do not
					// overwrite the local row with the stale server copy —
					// otherwise a failed replay would lose the edit.
					continue;
				}
			}

			stored.push(msg);
		} catch (err) {
			console.warn(
				"skipped delta message that failed to apply",
				original.id,
				err,
			);
		}
	}

	if (stored.length > 0) {
		ensure();
		try {
			await messagesRepo.upsertMany(stored);
		} catch (err) {
			// One poisoned row must not block the whole page: retry one by one
			// and skip only the records that fail to persist.
			console.warn("delta message batch failed, retrying per record", err);
			for (const msg of stored) {
				ensure();
				try {
					await messagesRepo.upsert(msg);
				} catch (recordError) {
					console.warn(
						"skipped unpersistable delta message",
						msg.id,
						recordError,
					);
				}
			}
		}
	}
}

// applyThreadMessages stores the thread messages of the delta with the
// same conflict resolution as top-level messages: queued/failed locals
// are kept for the outbox, and LWW decides between a queued edit and a
// fresher server edit.
function isValidThreadMessage(
	original: Message,
): original is Message & { threadId: string } {
	return (
		original !== null &&
		typeof original === "object" &&
		typeof original.id === "string" &&
		original.id !== "" &&
		typeof original.chatId === "string" &&
		original.chatId !== "" &&
		typeof original.threadId === "string" &&
		original.threadId !== ""
	);
}

async function applyThreadMessages(
	threadMessages: Message[],
	outbox: OutboxOp[],
	pendingReactionIds: Set<string>,
	ensure: EnsureAccount,
): Promise<void> {
	if (threadMessages.length === 0) return;

	const stored: { threadId: string; msg: Message }[] = [];
	// Ids that already existed locally: a delta replay must not count them as
	// new replies in the thread record.
	const localIds = new Set<string>();

	for (const original of threadMessages) {
		if (!isValidThreadMessage(original)) {
			console.warn("skipped malformed delta thread message", original);
			continue;
		}

		ensure();
		try {
			const local = await threadMessagesRepo.getById(
				original.threadId,
				original.id,
			);
			if (local !== undefined)
				localIds.add(`${original.threadId}:${original.id}`);

			if (local?.status === "queued" || local?.status === "failed") {
				continue;
			}

			// Same optimistic-reaction guard as top-level messages: a queued
			// reaction op keeps the local aggregate until its replay lands.
			const msg =
				pendingReactionIds.has(original.id) && local?.reactions !== undefined
					? { ...original, reactions: local.reactions }
					: original;
			if (msg.threadId === undefined) continue;

			const editOp = outbox.find(
				(o) => o.kind === "edit" && o.messageId === msg.id,
			);
			if (editOp !== undefined && editOp.kind === "edit") {
				if (serverEditWins(editOp, msg)) {
					await outboxRepo.remove(editOp.opId);
					if (editOp.pendingFileClientIds.length > 0) {
						await pendingBlobsRepo.deleteMany(editOp.pendingFileClientIds);
					}
				} else {
					// Same as top-level messages: without a (newer) server
					// editedAt the local edit stays for replay.
					continue;
				}
			}

			stored.push({ threadId: msg.threadId, msg });
		} catch (err) {
			console.warn(
				"skipped delta thread message that failed to apply",
				original.id,
				err,
			);
		}
	}

	if (stored.length > 0) {
		// Group by thread to keep the per-thread upsertMany contract.
		const byThread = new Map<string, Message[]>();
		for (const { threadId, msg } of stored) {
			const list = byThread.get(threadId) ?? [];
			list.push(msg);
			byThread.set(threadId, list);
		}
		for (const [threadId, list] of byThread) {
			ensure();
			try {
				await threadMessagesRepo.upsertMany(list, threadId);
			} catch (err) {
				console.warn(
					"delta thread message batch failed, retrying per record",
					err,
				);
				for (const msg of list) {
					ensure();
					try {
						await threadMessagesRepo.upsert(msg, threadId);
					} catch (recordError) {
						console.warn(
							"skipped unpersistable delta thread message",
							msg.id,
							recordError,
						);
					}
				}
			}
			// The "N replies" link reads threads.messageCount: count a message
			// the first time it lands. A delta replay finds the row locally and
			// must not count it twice (see the `stored` push above).
			const known = list.filter((m) =>
				localIds.has(`${threadId}:${m.id}`),
			).length;
			const added = list.length - known;
			if (added > 0) await threadsRepo.bumpMessageCount(threadId, added);
		}
	}
}

// applyDeletions marks the deleted messages of the delta and cleans up the
// outbox operations that became redundant.
async function applyDeletions(
	deletedMessages: SyncResponse["deletedMessages"],
	outbox: OutboxOp[],
	ensure: EnsureAccount,
): Promise<void> {
	for (const d of deletedMessages) {
		ensure();
		if (
			d === null ||
			typeof d !== "object" ||
			typeof d.chatId !== "string" ||
			d.chatId === "" ||
			typeof d.messageId !== "string" ||
			d.messageId === ""
		) {
			console.warn("skipped malformed delta deletion", d);
			continue;
		}
		try {
			// The tombstone wins over a queued send. Keeping the send (or merely
			// skipping the tombstone) would replay the message after the delete and
			// bring it back for every participant; the local tombstone also blocks
			// the outbox from retrying this id between this tick and the next one.
			await markLocalTombstone(d.messageId);
			const sendOp = outbox.find(
				(o) => o.kind === "send" && o.msgId === d.messageId,
			);
			if (sendOp !== undefined && sendOp.kind === "send") {
				if (sendOp.pendingFileClientIds.length > 0) {
					await pendingBlobsRepo.deleteMany(sendOp.pendingFileClientIds);
				}
				await outboxRepo.remove(sendOp.opId);
			}

			// If we have a queued delete-op, it's now redundant — the
			// server already removed the message, so the op is a no-op.
			const deleteOp = outbox.find(
				(o) => o.kind === "delete" && o.messageId === d.messageId,
			);
			if (deleteOp !== undefined) {
				await outboxRepo.remove(deleteOp.opId);
			}

			// An edit, reaction or pin of a deleted message can never succeed:
			// replaying it would only fail with 404 and resurrect the row as
			// "failed". The tombstone wins, so the queued intent is dropped.
			await dropOpsForDeletedMessage(outbox, d.messageId);

			await messagesRepo.applyDelete(d.chatId, d.messageId);

			// The same tombstone covers the messages of the threads: they live in
			// their own store, and a deleted thread message has to disappear from
			// it as well.
			const threadMessage = await threadMessagesRepo.getByIdAny(
				d.messageId,
				d.chatId,
			);
			if (threadMessage !== undefined) {
				await threadMessagesRepo.applyDelete(
					threadMessage.threadId,
					d.messageId,
				);
			}
		} catch (err) {
			console.warn(
				"skipped delta deletion that failed to apply",
				d.messageId,
				err,
			);
		}
	}
}

// applyReactionUpdates folds the recomputed server aggregates into the
// local stores. Each entry is an authoritative REPLACE for its message,
// except when a local reaction op is still queued for the same message:
// the delta predates the queued tap, so the optimistic row is kept and the
// op replays on the next outbox tick.
async function applyReactionUpdates(
	reactionUpdates: ReactionUpdate[],
	pendingReactionIds: Set<string>,
	ensure: EnsureAccount,
): Promise<void> {
	for (const update of reactionUpdates) {
		ensure();
		if (
			update === null ||
			typeof update !== "object" ||
			typeof update.messageId !== "string" ||
			update.messageId === "" ||
			!Array.isArray(update.reactions)
		) {
			console.warn("skipped malformed delta reaction update", update);
			continue;
		}
		if (pendingReactionIds.has(update.messageId)) continue;
		// A tombstone applied in this same delta (or an earlier one) wins:
		// the merge helper also skips rows already marked deleted.
		if (isLocallyTombstoned(update.messageId)) continue;
		try {
			await applyReactionsState(
				update.messageId,
				update.reactions,
				update.chatId,
			);
		} catch (err) {
			console.warn(
				"skipped delta reaction update that failed",
				update.messageId,
				err,
			);
		}
	}
}

// applyReadUpdates folds read receipts into the readBy lists. The merge is
// the same idempotent append the SSE handler uses (see messageStateMerges):
// receipts are monotonic — readers only accumulate and deliveryStatus only
// promotes toward "read" — so there is no last-writer-wins comparison to
// make: a duplicate or out-of-order delivery appends nothing, and a server
// snapshot that predates a locally recorded read can never resurrect an
// unread state. In particular a queued local read op (see
// useMessageReadStatuses, which marks the row read optimistically and
// enqueues the receipt while offline) needs no guard here: the additive
// merge converges with it instead of fighting it.
async function applyReadUpdates(
	readUpdates: ReadUpdate[],
	ensure: EnsureAccount,
): Promise<void> {
	for (const update of readUpdates) {
		ensure();
		if (
			update === null ||
			typeof update !== "object" ||
			typeof update.messageId !== "string" ||
			update.messageId === "" ||
			typeof update.userId !== "string" ||
			update.userId === ""
		) {
			console.warn("skipped malformed delta read update", update);
			continue;
		}
		// Only receipts promote state; any other status carries no reader to
		// merge and must not flip deliveryStatus.
		if (update.status !== "read") continue;
		try {
			await applyReadState(update.messageId, update.userId, update.chatId);
		} catch (err) {
			console.warn(
				"skipped delta read update that failed",
				update.messageId,
				err,
			);
		}
	}
}

async function forgetPinnedMessage(op: OutboxOpPin): Promise<void> {
	const chat = await chatsRepo.getById(op.chatId);
	if (chat === undefined) return;

	const pinned = (chat.pinnedMessageIds ?? []).filter(
		(id) => id !== op.messageId,
	);
	await chatsRepo.setPinnedMessageIds(op.chatId, pinned);
}

// dropOpsForDeletedMessage removes the queued operations whose target was
// deleted elsewhere. Staged blobs of a dropped edit are released too: keeping
// them would leak storage with no operation left to upload them.
async function dropOpsForDeletedMessage(
	outbox: OutboxOp[],
	messageId: string,
): Promise<void> {
	for (const op of outbox) {
		if (op.kind === "edit" && op.messageId === messageId) {
			if (op.pendingFileClientIds.length > 0) {
				await pendingBlobsRepo.deleteMany(op.pendingFileClientIds);
			}
			await outboxRepo.remove(op.opId);
			continue;
		}

		if (op.kind === "pin" && op.messageId === messageId) {
			// The tombstone removes the pin server-side, so the local list
			// must lose the id in both directions. Reverting previousPinned
			// would re-pin a deleted message when the queued op was an unpin.
			await forgetPinnedMessage(op);
			await outboxRepo.remove(op.opId);
			continue;
		}

		if (op.kind === "reaction" && op.messageId === messageId) {
			await outboxRepo.remove(op.opId);
		}
	}
}

export function pullDelta(
	token: string,
	since: string | null,
	signal?: AbortSignal,
	limit?: number,
	sinceId?: string,
): Promise<SyncResponse> {
	return getSync(token, since ?? DEFAULT_SINCE, signal, limit, sinceId);
}

// maxSyncRounds bounds one sync tick: a chat receiving live writes could
// otherwise keep every page full forever. The cursor below always points
// at undelivered data, so the remainder arrives on the next tick.
export const maxSyncRounds = 50;

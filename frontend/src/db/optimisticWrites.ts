import type { FileInfo, Message } from "../types/api.ts";
import { getActiveAccountKey, getDB } from "./init.ts";
import {
	dropReplacedLocalFileUrls,
	releaseLocalFileUrls,
} from "./localFileUrls.ts";
import {
	dropDecryptedFiles,
	messagesRepo,
	type StoredStatus,
} from "./messagesRepo.ts";
import { metaRepo } from "./metaRepo.ts";
import { notify } from "./notify.ts";
import { outboxRepo } from "./outboxRepo.ts";
import { pendingBlobsRepo } from "./pendingBlobsRepo.ts";
import type {
	OptimisticStoreName,
	OptimisticTx,
	OutboxOpDelete,
	OutboxOpEdit,
	OutboxOpSend,
	PendingBlob,
} from "./schema.ts";
import { threadMessagesRepo } from "./threadMessagesRepo.ts";
import { threadsRepo } from "./threadsRepo.ts";

export interface OptimisticMessageWrite {
	message: Message;
	// undefined writes the main feed, otherwise the thread store holding the row.
	storageThreadId: string | undefined;
	status: StoredStatus;
	// Blobs staged in memory by prepareFilePayloads: persisted here, in the
	// same commit as the row and the op.
	blobs: PendingBlob[];
	op: OutboxOpSend | OutboxOpEdit;
	// True for thread sends: the reply counter bumps in the same commit.
	// Edits never bump it.
	bumpThreadCount?: boolean;
}

// writeOptimisticMessage commits the optimistic row, the staged blobs and the
// outbox op in one readwrite transaction. A crash anywhere before tx.done
// leaves nothing behind (the user sees the pre-send state), and an error
// propagates so the existing catch/toast path runs instead of masking a
// half-send as a success. Post-commit effects (preview-URL revocation,
// notify) run only after tx.done for the same reason the repos do them last:
// a failed put must not leave the stored row pointing at a revoked URL.
export async function writeOptimisticMessage(
	write: OptimisticMessageWrite,
): Promise<void> {
	const db = await getDB();
	const storeNames: OptimisticStoreName[] =
		write.storageThreadId === undefined
			? ["messages", "pendingBlobs", "outbox"]
			: write.bumpThreadCount === true
				? ["threadMessages", "threads", "pendingBlobs", "outbox"]
				: ["threadMessages", "pendingBlobs", "outbox"];
	const tx: OptimisticTx = db.transaction(storeNames, "readwrite");
	try {
		let previousFiles: FileInfo[] | undefined;
		if (write.storageThreadId === undefined) {
			previousFiles = (
				await messagesRepo.upsertInTx(tx, write.message, write.status)
			)?.files;
		} else {
			previousFiles = (
				await threadMessagesRepo.upsertInTx(
					tx,
					write.message,
					write.storageThreadId,
					write.status,
				)
			)?.files;
			if (write.bumpThreadCount === true) {
				await threadsRepo.bumpMessageCountInTx(tx, write.storageThreadId, 1);
			}
		}
		await pendingBlobsRepo.putManyInTx(tx, write.blobs);
		await outboxRepo.enqueueInTx(tx, write.op);
		await tx.done;
		dropReplacedLocalFileUrls(previousFiles, write.message.files);
		notify();
	} catch (err) {
		// A JS throw between puts does NOT abort an IndexedDB transaction on
		// its own: without an explicit abort the requests issued so far would
		// still commit, leaving the half-send this writer exists to prevent.
		try {
			tx.abort();
		} catch {
			// The transaction already finished: nothing to roll back.
		}
		// The aborted transaction rejects tx.done; nothing observes it.
		await tx.done.catch(() => undefined);
		throw err;
	}
}

export interface OptimisticDeleteWrite {
	chatId: string;
	messageId: string;
	// undefined deletes from the main feed, otherwise from the thread store.
	storageThreadId: string | undefined;
	// "tombstone" keeps a deleted marker row and enqueues the server delete;
	// "remove" drops a never-delivered row together with its queued op.
	mode: "tombstone" | "remove";
	// Delete op to enqueue (tombstone mode only).
	op?: OutboxOpDelete;
	// Superseded queued send/edit ops dropped in the same commit, with the
	// staged blobs they referenced. Arrays because a message can hold both a
	// queued send and a queued edit; dropping only one would leave the other
	// to 404 against a row that no longer exists.
	cancelOpIds: string[];
	cancelBlobIds: string[];
}

// writeOptimisticDelete commits the row tombstone/removal, the cancelled op
// (if any) and the delete op in one readwrite transaction: the same
// all-or-nothing contract as writeOptimisticMessage. Errors propagate.
export async function writeOptimisticDelete(
	write: OptimisticDeleteWrite,
): Promise<void> {
	const db = await getDB();
	const storeNames: OptimisticStoreName[] =
		write.storageThreadId === undefined
			? ["messages", "pendingBlobs", "outbox"]
			: ["threadMessages", "pendingBlobs", "outbox"];
	const tx: OptimisticTx = db.transaction(storeNames, "readwrite");
	try {
		let removedFiles: FileInfo[] | undefined;
		if (write.mode === "tombstone") {
			removedFiles =
				write.storageThreadId === undefined
					? (
							await messagesRepo.applyDeleteInTx(
								tx,
								write.chatId,
								write.messageId,
							)
						).files
					: (
							await threadMessagesRepo.applyDeleteInTx(
								tx,
								write.storageThreadId,
								write.messageId,
							)
						).files;
			if (write.op !== undefined) {
				await outboxRepo.enqueueInTx(tx, write.op);
			}
		} else {
			removedFiles =
				write.storageThreadId === undefined
					? (await messagesRepo.removeInTx(tx, write.chatId, write.messageId))
							.files
					: (
							await threadMessagesRepo.removeInTx(
								tx,
								write.storageThreadId,
								write.messageId,
							)
						).files;
		}
		for (const opId of write.cancelOpIds) {
			await outboxRepo.removeInTx(tx, opId);
		}
		await pendingBlobsRepo.deleteManyInTx(tx, write.cancelBlobIds);
		await tx.done;
		// Post-commit effects mirror the non-atomic repos: previews die with
		// the row, and the main store additionally scrubs decrypted bytes.
		releaseLocalFileUrls(removedFiles);
		if (write.storageThreadId === undefined) {
			await dropDecryptedFiles(removedFiles);
		}
		notify();
	} catch (err) {
		// See writeOptimisticMessage: a JS throw must explicitly abort, or
		// the puts issued so far still commit.
		try {
			tx.abort();
		} catch {
			// The transaction already finished: nothing to roll back.
		}
		await tx.done.catch(() => undefined);
		throw err;
	}
}

// sweepUnreferencedPendingBlobs deletes staged blobs no outbox op references:
// leftovers of pre-atomic crashes (row written, enqueue never landed) and of
// ops whose blob cleanup never ran. Every live op lists its blobs in
// pendingFileClientIds, so an unreferenced blob can never be needed by a
// pending upload; blobs of completed uploads are already on the server.
//
// The ops are read twice around the blob keys: a concurrent send commits its
// blobs and its op atomically, so a blob visible in the first read whose op is
// missing from both op reads cannot belong to a live send.
//
// Queued rows without a matching op are deliberately left alone: that state is
// indistinguishable from "the op completed and only the row-status write was
// lost" (the message IS on the server), and deleting or failing them could
// lose delivered data. The existing reconcileOrphanedSends already marks stale
// ones failed after a grace period.
export async function sweepUnreferencedPendingBlobs(): Promise<{
	removed: number;
}> {
	const db = await getDB();
	const opsBefore = await db.getAll("outbox");
	const keys = await db.getAllKeys("pendingBlobs");
	const opsAfter = await db.getAll("outbox");
	const referenced = new Set<string>();
	for (const op of [...opsBefore, ...opsAfter]) {
		if (op.kind === "send" || op.kind === "edit") {
			for (const id of op.pendingFileClientIds) referenced.add(id);
		}
	}
	const orphans = keys.filter((key) => !referenced.has(key));
	if (orphans.length > 0) {
		const tx = db.transaction("pendingBlobs", "readwrite");
		await Promise.all(orphans.map((id) => tx.store.delete(id)));
		await tx.done;
	}
	return { removed: orphans.length };
}

const ORPHAN_SWEEP_FLAG = "optimisticOrphanSweep.v1";

// sweptAccounts keeps the one-time sweep to once per account per session; the
// meta flag persists it across restarts. sweepInFlight de-duplicates
// concurrent callers (React StrictMode double-invokes the startup effect).
const sweptAccounts = new Set<string>();
const sweepInFlight = new Map<
	string,
	Promise<{ removed: number; skipped: boolean }>
>();

// ensureOptimisticOrphanSweep runs the orphan sweep once per account database:
// skipped (not failed) when the version flag is already set. A failure
// propagates to the caller — the startup hook logs it without blocking
// sign-in — and clears the in-flight entry so the next launch retries.
export function ensureOptimisticOrphanSweep(): Promise<{
	removed: number;
	skipped: boolean;
}> {
	const accountKey = getActiveAccountKey() ?? "";
	// Session guard first: a completed sweep reports skipped without
	// replaying the first run's result to later callers.
	if (sweptAccounts.has(accountKey))
		return Promise.resolve({ removed: 0, skipped: true });
	const cached = sweepInFlight.get(accountKey);
	if (cached !== undefined) return cached;
	const run = (async () => {
		if (sweptAccounts.has(accountKey)) return { removed: 0, skipped: true };
		if ((await metaRepo.get(ORPHAN_SWEEP_FLAG)) === true) {
			sweptAccounts.add(accountKey);
			return { removed: 0, skipped: true };
		}
		const { removed } = await sweepUnreferencedPendingBlobs();
		await metaRepo.set(ORPHAN_SWEEP_FLAG, true);
		sweptAccounts.add(accountKey);
		return { removed, skipped: false };
	})();
	sweepInFlight.set(accountKey, run);
	void run.then(
		() => undefined,
		() => {
			sweepInFlight.delete(accountKey);
		},
	);
	return run;
}

import { outboxRepo, pendingBlobsRepo } from "../repositories.ts";
import { getChanges, getFileLifecycle, getStorage } from "../runtime.ts";
import { getActiveAccountKey, metaRepo } from "../storage.ts";
import type { FileInfo, Message } from "../types/api.ts";
import type {
	OptimisticStoreName,
	OutboxOpDelete,
	OutboxOpEdit,
	OutboxOpSend,
	PendingBlob,
	StoredStatus,
} from "../types/storage.ts";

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
// outbox op in one readwrite transaction. The host runs commit/abort around
// the callback; post-commit effects run only after the transaction succeeds.
export async function writeOptimisticMessage(
	write: OptimisticMessageWrite,
): Promise<void> {
	const storeNames: OptimisticStoreName[] =
		write.storageThreadId === undefined
			? ["messages", "pendingBlobs", "outbox"]
			: write.bumpThreadCount === true
				? ["threadMessages", "threads", "pendingBlobs", "outbox"]
				: ["threadMessages", "pendingBlobs", "outbox"];
	let previousFiles: FileInfo[] | undefined;
	await getStorage().runReadWriteTx(storeNames, async (tx) => {
		if (write.storageThreadId === undefined) {
			previousFiles = (await tx.upsertMessage(write.message, write.status))
				?.files;
		} else {
			previousFiles = (
				await tx.upsertThreadMessage(
					write.message,
					write.storageThreadId,
					write.status,
				)
			)?.files;
			if (write.bumpThreadCount === true) {
				await tx.bumpThreadCount(write.storageThreadId, 1);
			}
		}
		await tx.putPendingBlobs(write.blobs);
		await tx.enqueueOutbox(write.op);
	});
	getFileLifecycle().dropReplacedLocalFileUrls(
		previousFiles,
		write.message.files,
	);
	getChanges().notify();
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
	// staged blobs they referenced.
	cancelOpIds: string[];
	cancelBlobIds: string[];
}

// writeOptimisticDelete commits the row tombstone/removal, the cancelled op
// (if any) and the delete op in one readwrite transaction.
export async function writeOptimisticDelete(
	write: OptimisticDeleteWrite,
): Promise<void> {
	const storeNames: OptimisticStoreName[] =
		write.storageThreadId === undefined
			? ["messages", "pendingBlobs", "outbox"]
			: ["threadMessages", "pendingBlobs", "outbox"];
	let removedFiles: FileInfo[] | undefined;
	await getStorage().runReadWriteTx(storeNames, async (tx) => {
		if (write.mode === "tombstone") {
			removedFiles =
				write.storageThreadId === undefined
					? await tx.applyDeleteMessage(write.chatId, write.messageId)
					: await tx.applyDeleteThreadMessage(
							write.storageThreadId,
							write.messageId,
						);
			if (write.op !== undefined) {
				await tx.enqueueOutbox(write.op);
			}
		} else {
			removedFiles =
				write.storageThreadId === undefined
					? await tx.removeMessage(write.chatId, write.messageId)
					: await tx.removeThreadMessage(
							write.storageThreadId,
							write.messageId,
						);
		}
		for (const opId of write.cancelOpIds) {
			await tx.removeOutbox(opId);
		}
		await tx.deletePendingBlobs(write.cancelBlobIds);
	});
	// Post-commit effects mirror the non-atomic repos: previews die with
	// the row, and the main store additionally scrubs decrypted bytes.
	getFileLifecycle().releaseLocalFileUrls(removedFiles);
	if (write.storageThreadId === undefined) {
		await getFileLifecycle().dropDecryptedFiles(removedFiles);
	}
	getChanges().notify();
}

const ACCOUNT_CHANGED = "sync account changed";

// sweepUnreferencedPendingBlobs deletes staged blobs no outbox op references.
export async function sweepUnreferencedPendingBlobs(): Promise<{
	removed: number;
}> {
	const accountKey = getActiveAccountKey();
	const ensureAccount = () => {
		if (getActiveAccountKey() !== accountKey) {
			throw new Error(ACCOUNT_CHANGED);
		}
	};
	ensureAccount();
	const opsBefore = await outboxRepo.list();
	ensureAccount();
	const keys = await pendingBlobsRepo.listIds();
	ensureAccount();
	const opsAfter = await outboxRepo.list();
	ensureAccount();
	const referenced = new Set<string>();
	for (const op of [...opsBefore, ...opsAfter]) {
		if (op.kind === "send" || op.kind === "edit") {
			for (const id of op.pendingFileClientIds) referenced.add(id);
		}
	}
	// Avatar intents store their staged blob id in meta rather than in an
	// outbox op; without this reference the sweep would delete an offline
	// avatar upload before the next sync replays it.
	const intents = await metaRepo.get("pendingChatIntents");
	ensureAccount();
	if (Array.isArray(intents)) {
		for (const intent of intents) {
			if (
				typeof intent === "object" &&
				intent !== null &&
				(intent as { kind?: unknown }).kind === "avatar" &&
				typeof (intent as { blobId?: unknown }).blobId === "string"
			) {
				referenced.add((intent as { blobId: string }).blobId);
			}
		}
	}
	const orphans = keys.filter((key) => !referenced.has(key));
	if (orphans.length > 0) {
		ensureAccount();
		await pendingBlobsRepo.deleteMany(orphans);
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

export function ensureOptimisticOrphanSweep(): Promise<{
	removed: number;
	skipped: boolean;
}> {
	const accountKey = getActiveAccountKey() ?? "";
	if (sweptAccounts.has(accountKey))
		return Promise.resolve({ removed: 0, skipped: true });
	const cached = sweepInFlight.get(accountKey);
	if (cached !== undefined) return cached;
	const activeKey = getActiveAccountKey();
	const run = (async () => {
		if (sweptAccounts.has(accountKey)) return { removed: 0, skipped: true };
		if ((await metaRepo.get(ORPHAN_SWEEP_FLAG)) === true) {
			sweptAccounts.add(accountKey);
			return { removed: 0, skipped: true };
		}
		if (getActiveAccountKey() !== activeKey) {
			throw new Error(ACCOUNT_CHANGED);
		}
		const { removed } = await sweepUnreferencedPendingBlobs();
		if (getActiveAccountKey() !== activeKey) {
			throw new Error(ACCOUNT_CHANGED);
		}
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

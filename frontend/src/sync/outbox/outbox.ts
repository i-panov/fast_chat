// Unified outbox policy (3C.2): the three queue layers — the foreground
// runner (outboxProcessor), the background sync event (backgroundOutbox)
// and the UI sender (useMessageSender) — share this single class. Timing
// constants and the stored-row format are unchanged; only the ownership
// moved. outboxProcessor.ts and backgroundOutbox.ts stay as thin runners
// so existing import paths keep working.
import {
	clearBackgroundSession,
	readBackgroundSession,
} from "../../db/backgroundSession.ts";
import { getActiveAccountKey, setActiveAccountKey } from "../../db/init.ts";
import { outboxRepo } from "../../db/outboxRepo.ts";
import type { OutboxOp, OutboxOpEdit, OutboxOpSend } from "../../db/schema.ts";
import { purgeSupersededChatOps } from "./outboxChatOps.ts";
import {
	ensureAccount,
	failOp,
	reconcileOrphanedSends,
	runOp,
} from "./outboxOps.ts";
import {
	extractRetryAfterMs,
	isTransient,
	isUnauthorized,
	type OutboxResult,
} from "./outboxPolicy.ts";
import { hydrateTombstones } from "./tombstones.ts";

export type { OutboxResult };
export { extractRetryAfterMs };

type LockManagerLike = {
	request<T>(name: string, callback: (lock: unknown) => Promise<T>): Promise<T>;
};

// The worker shares the outbox with open tabs, so it must take the same Web
// Lock the tab takes in syncEngine (`fastchat-sync:<account>`). Without it a
// background run started by Background Sync could send the same queued ops
// while a tab is already sending them.
function withAccountLock<T>(
	accountKey: string,
	run: () => Promise<T>,
): Promise<T> {
	const locks = (navigator as Navigator & { locks?: LockManagerLike }).locks;
	if (locks === undefined) return run();
	return locks.request(`fastchat-sync:${accountKey}`, () => run());
}

// Background Sync events may overlap: a second one can start while the first
// is still awaiting the network. Both mutate the process-wide active account,
// so they run one after another instead of interleaving their IDB writes.
let backgroundRunQueue: Promise<void> = Promise.resolve();

/**
 * The single outbox policy: enqueue, retry with backoff + Retry-After,
 * cancel, drop-terminally-rejected, persist-uploaded-file-ids. The class is
 * stateless — all state lives in IndexedDB — so one shared instance serves
 * the foreground runner, the background sync event and the UI sender.
 */
export class Outbox {
	/** Queue an operation. Stored-row format unchanged (OutboxOp). */
	enqueue(op: OutboxOp): Promise<void> {
		return outboxRepo.enqueue(op);
	}

	/**
	 * Clear the terminal failure of a send/edit op so the next tick retries
	 * it. Returns true when an op was reset.
	 */
	async resetFailed(chatId: string, messageId: string): Promise<boolean> {
		const ops = await outboxRepo.list();
		const op = ops.find(
			(o) =>
				o.status === "failed" &&
				o.chatId === chatId &&
				((o.kind === "send" && o.msgId === messageId) ||
					(o.kind === "edit" && o.messageId === messageId)),
		);
		if (op !== undefined) {
			op.status = undefined;
			op.attempts = 0;
			await outboxRepo.update(op);
			return true;
		}
		return false;
	}

	/**
	 * Read-only lookup of the pending send/edit ops for a message. Used by
	 * the delete path to decide between a local cancel and a server delete:
	 * a failed edit alone (failedEditOnly) means the row was delivered
	 * earlier and must be deleted server-side.
	 */
	async findSendOrEdit(
		chatId: string,
		messageId: string,
	): Promise<{
		sendOp: OutboxOpSend | undefined;
		editOp: OutboxOpEdit | undefined;
	}> {
		const ops = await outboxRepo.list();
		let sendOp: OutboxOpSend | undefined;
		let editOp: OutboxOpEdit | undefined;
		for (const op of ops) {
			if (op.chatId !== chatId) continue;
			if (op.kind === "send" && op.msgId === messageId) sendOp = op;
			else if (op.kind === "edit" && op.messageId === messageId) editOp = op;
		}
		return { sendOp, editOp };
	}

	/**
	 * Drain the queue: run every pending op, pausing on the first transient
	 * failure (the caller owns the backoff timer and honours retryAfterMs).
	 * Terminally rejected ops are dropped (reaction/pin/read, with optimistic
	 * state reverted) or marked failed (send/edit/delete).
	 */
	async drain(token: string): Promise<OutboxResult> {
		// Every write below resolves the active database lazily. Pin the account
		// for this run and abort before a store call once it changes, so ops,
		// statuses and uploadedFileIds never land in another account's DB.
		const accountKey = getActiveAccountKey();
		ensureAccount(accountKey);
		await reconcileOrphanedSends(accountKey);
		const ops = await outboxRepo.list();
		ensureAccount(accountKey);

		// Delete-wins coalescing: a queued delete supersedes earlier queued
		// renames/members/pins of the same chat, no matter which tab queued
		// them. Purge before the loop — by the time the delete's own runner
		// executes, an earlier rename would already have drained.
		let queue = ops;
		if (ops.some((op) => op.kind === "chatDelete")) {
			for (const op of ops) {
				if (op.kind === "chatDelete") {
					await purgeSupersededChatOps(op.chatId, op.opId);
				}
			}
			ensureAccount(accountKey);
			queue = await outboxRepo.list();
		}

		for (const op of queue) {
			if (op.status === "failed") continue;

			try {
				ensureAccount(accountKey);
				await runOp(op, token, accountKey);
				ensureAccount(accountKey);
			} catch (err) {
				// An expired session is not a property of the queued operation:
				// fail it only if the server rejected the operation itself. The
				// caller re-authenticates and the queue survives.
				if (isUnauthorized(err)) throw err;
				if (isTransient(err)) {
					return {
						completed: false,
						retryAfterMs: extractRetryAfterMs(err),
					};
				}
				ensureAccount(accountKey);
				await failOp(op, err);
			}
		}

		return { completed: true, retryAfterMs: null };
	}

	/**
	 * Run the queued operations from the Service Worker, without a window.
	 * Serialized process-wide; a transient failure is rethrown so the
	 * browser retries the Background Sync event with its own backoff. An
	 * expired session is not retried: the credentials are dropped and the
	 * application mirrors fresh ones on the next login.
	 */
	static runInBackground(): Promise<void> {
		const run = backgroundRunQueue.then(() => Outbox.runInBackgroundLocked());
		// Keep the queue alive after a rejection: the next event still runs.
		backgroundRunQueue = run.catch(() => undefined);
		return run;
	}

	private static async runInBackgroundLocked(): Promise<void> {
		const session = await readBackgroundSession();
		if (session === null) return;

		const previousAccount = getActiveAccountKey();
		setActiveAccountKey(session.accountKey);
		try {
			await withAccountLock(session.accountKey, async () => {
				// Same per-account hydration as the tab tick: the worker's
				// module state starts empty per launch.
				await hydrateTombstones(session.accountKey);
				const { completed } = await outbox.drain(session.token);
				if (!completed) {
					// The browser retries a rejected sync event with its own backoff;
					// a resolved one would drop the queue until the next launch.
					throw new Error("background outbox paused by a transient failure");
				}
			});
		} catch (error) {
			if (isUnauthorized(error)) {
				await clearBackgroundSession();
				return;
			}

			throw error;
		} finally {
			setActiveAccountKey(previousAccount);
		}
	}
}

/** Shared instance: the Outbox is stateless, all state lives in IndexedDB. */
export const outbox = new Outbox();

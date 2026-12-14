import { getDB } from "../db/init.ts";
import { notify } from "../db/notify.ts";
import type { ReactionSummary } from "../types/api.ts";

// Shared merge logic for reactions and read receipts, used by both the SSE
// handlers (useSseEvents) and the sync delta applier. Reads and reactions
// arrive through either channel in any order, so both must merge the same
// way instead of each duplicating the rules.

// appendReader unions one reader into a readBy list. Receipts are
// monotonic (a reader never unread), so the merge is an idempotent append:
// no timestamps are compared and nothing is ever removed.
export function appendReader(
	existing: string[] | undefined,
	readerId: string,
): string[] {
	if (existing?.includes(readerId) === true) return existing;
	return [...(existing ?? []), readerId];
}

// applyReadState records that readerId read messageId. It touches both
// message stores (a row lives in exactly one of them; the container is
// resolved by id, like the SSE path does) inside a single readwrite
// transaction, so two concurrent receipts re-read and union instead of
// read-modify-write racing and dropping each other. deliveryStatus only
// ever promotes toward "read": a replay must never resurrect an unread
// state over a locally recorded read.
export async function applyReadState(
	messageId: string,
	readerId: string,
): Promise<void> {
	const db = await getDB();
	const tx = db.transaction(["messages", "threadMessages"], "readwrite");

	const existing = await tx.objectStore("messages").get(messageId);
	if (existing !== undefined) {
		await tx.objectStore("messages").put({
			...existing,
			deliveryStatus: "read",
			readBy: appendReader(existing.readBy, readerId),
			_updatedAt: new Date().toISOString(),
		});
	}

	const existingThread = await tx.objectStore("threadMessages").get(messageId);
	if (existingThread !== undefined) {
		await tx.objectStore("threadMessages").put({
			...existingThread,
			deliveryStatus: "read",
			readBy: appendReader(existingThread.readBy, readerId),
			_updatedAt: new Date().toISOString(),
		});
	}

	await tx.done;
	notify();
}

// applyViewCount stores the monotonic channel view counter in both message
// stores. Older rows without the counter are treated as zero.
export async function applyViewCount(
	messageId: string,
	viewCount: number,
): Promise<void> {
	const db = await getDB();
	const tx = db.transaction(["messages", "threadMessages"], "readwrite");
	for (const storeName of ["messages", "threadMessages"] as const) {
		const existing = await tx.objectStore(storeName).get(messageId);
		if (existing === undefined) continue;
		if ((existing.viewCount ?? 0) >= viewCount) continue;
		await tx.objectStore(storeName).put({
			...existing,
			viewCount,
			_updatedAt: new Date().toISOString(),
		});
	}
	await tx.done;
	notify();
}

// applyReactionsState replaces the reaction aggregate of messageId in both
// stores. The caller passes the authoritative server aggregate (the delta
// carries recomputed aggregates, not diffs), hence a plain replace rather
// than a merge. Tombstoned/deleted rows are left alone: the delete wins.
export async function applyReactionsState(
	messageId: string,
	reactions: ReactionSummary[],
): Promise<void> {
	const db = await getDB();
	const tx = db.transaction(["messages", "threadMessages"], "readwrite");
	for (const storeName of ["messages", "threadMessages"] as const) {
		const existing = await tx.objectStore(storeName).get(messageId);
		if (existing === undefined) continue;
		if (existing.status === "deleted") continue;
		await tx.objectStore(storeName).put({
			...existing,
			reactions,
			_updatedAt: new Date().toISOString(),
		});
	}
	await tx.done;
	notify();
}

import type { ReactionSummary } from "@fastchat/shared/types/api";
import { getDB } from "../db/init.ts";
import { notify } from "../db/notify.ts";

function sameReactions(
	left: ReactionSummary[] | undefined,
	right: ReactionSummary[] | undefined,
): boolean {
	const a = new Map((left ?? []).map((item) => [item.emoji, item]));
	const b = new Map((right ?? []).map((item) => [item.emoji, item]));
	if (a.size !== b.size) return false;
	for (const [emoji, item] of b) {
		const other = a.get(emoji);
		if (
			other === undefined ||
			other.count !== item.count ||
			other.me !== item.me
		) {
			return false;
		}
	}
	return true;
}

// Transactional pieces of the shared messageStateMerges helpers. Kept web-side
// because they open one multi-store IndexedDB transaction across messages and
// threadMessages; a SQLite adapter will implement the same StoragePort methods.
export async function appendReaderToStoredMessage(
	messageId: string,
	readerId: string,
	appendReader: (existing: string[] | undefined, readerId: string) => string[],
): Promise<void> {
	const db = await getDB();
	const tx = db.transaction(["messages", "threadMessages"], "readwrite");
	let changed = false;

	const existing = await tx.objectStore("messages").get(messageId);
	if (
		existing !== undefined &&
		(existing.deliveryStatus !== "read" || !existing.readBy?.includes(readerId))
	) {
		changed = true;
		await tx.objectStore("messages").put({
			...existing,
			deliveryStatus: "read",
			readBy: appendReader(existing.readBy, readerId),
			_updatedAt: new Date().toISOString(),
		});
	}

	const existingThread = await tx.objectStore("threadMessages").get(messageId);
	if (
		existingThread !== undefined &&
		(existingThread.deliveryStatus !== "read" ||
			!existingThread.readBy?.includes(readerId))
	) {
		changed = true;
		await tx.objectStore("threadMessages").put({
			...existingThread,
			deliveryStatus: "read",
			readBy: appendReader(existingThread.readBy, readerId),
			_updatedAt: new Date().toISOString(),
		});
	}

	await tx.done;
	if (changed) notify();
}

export async function applyViewCountWeb(
	messageId: string,
	viewCount: number,
): Promise<void> {
	const db = await getDB();
	const tx = db.transaction(["messages", "threadMessages"], "readwrite");
	let changed = false;
	for (const storeName of ["messages", "threadMessages"] as const) {
		const existing = await tx.objectStore(storeName).get(messageId);
		if (existing === undefined) continue;
		if ((existing.viewCount ?? 0) >= viewCount) continue;
		changed = true;
		await tx.objectStore(storeName).put({
			...existing,
			viewCount,
			_updatedAt: new Date().toISOString(),
		});
	}
	await tx.done;
	if (changed) notify();
}

export async function applyReactionsStateWeb(
	messageId: string,
	reactions: ReactionSummary[],
): Promise<void> {
	const db = await getDB();
	const tx = db.transaction(["messages", "threadMessages"], "readwrite");
	let changed = false;
	for (const storeName of ["messages", "threadMessages"] as const) {
		const existing = await tx.objectStore(storeName).get(messageId);
		if (existing === undefined) continue;
		if (existing.status === "deleted") continue;
		if (sameReactions(existing.reactions, reactions)) continue;
		changed = true;
		await tx.objectStore(storeName).put({
			...existing,
			reactions,
			_updatedAt: new Date().toISOString(),
		});
	}
	await tx.done;
	if (changed) notify();
}

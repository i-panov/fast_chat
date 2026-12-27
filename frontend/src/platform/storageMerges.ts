import type { ReactionSummary } from "@fastchat/shared/types/api";
import type { OptimisticStoreName } from "@fastchat/shared/types/storage";
import type { IDBPObjectStore } from "idb";
import { getDB } from "../db/init.ts";
import { notify } from "../db/notify.ts";
import type {
	FCSchema,
	StoredMessage,
	StoredThreadMessage,
} from "../db/schema.ts";
import { messageKey } from "../db/schema.ts";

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

async function getMessageRows(
	tx: IDBPObjectStore<FCSchema, OptimisticStoreName[], "messages", "readwrite">,
	messageId: string,
	chatId?: string,
): Promise<StoredMessage[]> {
	if (chatId !== undefined) {
		const row = await tx.get(messageKey(chatId, messageId));
		return row === undefined ? [] : [row];
	}
	return tx.index("id").getAll(messageId);
}

async function getThreadRows(
	tx: IDBPObjectStore<
		FCSchema,
		OptimisticStoreName[],
		"threadMessages",
		"readwrite"
	>,
	messageId: string,
	chatId?: string,
): Promise<StoredThreadMessage[]> {
	const rows = await tx.index("id").getAll(messageId);
	return chatId === undefined
		? rows
		: rows.filter((row) => row.chatId === chatId);
}

// Transactional pieces of the shared messageStateMerges helpers. Kept web-side
// because they open one multi-store IndexedDB transaction across messages and
// threadMessages; a SQLite adapter will implement the same StoragePort methods.
export async function appendReaderToStoredMessage(
	messageId: string,
	readerId: string,
	appendReader: (existing: string[] | undefined, readerId: string) => string[],
	chatId?: string,
): Promise<void> {
	const db = await getDB();
	const tx = db.transaction(["messages", "threadMessages"], "readwrite");
	let changed = false;

	const messageRows = await getMessageRows(
		tx.objectStore("messages"),
		messageId,
		chatId,
	);
	for (const existing of messageRows) {
		if (
			existing.deliveryStatus === "read" &&
			existing.readBy?.includes(readerId)
		) {
			continue;
		}
		changed = true;
		await tx.objectStore("messages").put({
			...existing,
			deliveryStatus: "read",
			readBy: appendReader(existing.readBy, readerId),
			_updatedAt: new Date().toISOString(),
		});
	}

	const threadRows = await getThreadRows(
		tx.objectStore("threadMessages"),
		messageId,
		chatId,
	);
	for (const existingThread of threadRows) {
		if (
			existingThread.deliveryStatus === "read" &&
			existingThread.readBy?.includes(readerId)
		) {
			continue;
		}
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
	chatId?: string,
): Promise<void> {
	const db = await getDB();
	const tx = db.transaction(["messages", "threadMessages"], "readwrite");
	let changed = false;
	const messageRows = await getMessageRows(
		tx.objectStore("messages"),
		messageId,
		chatId,
	);
	for (const existing of messageRows) {
		if ((existing.viewCount ?? 0) >= viewCount) continue;
		changed = true;
		await tx.objectStore("messages").put({
			...existing,
			viewCount,
			_updatedAt: new Date().toISOString(),
		});
	}
	const threadRows = await getThreadRows(
		tx.objectStore("threadMessages"),
		messageId,
		chatId,
	);
	for (const existing of threadRows) {
		if ((existing.viewCount ?? 0) >= viewCount) continue;
		changed = true;
		await tx.objectStore("threadMessages").put({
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
	chatId?: string,
): Promise<void> {
	const db = await getDB();
	const tx = db.transaction(["messages", "threadMessages"], "readwrite");
	let changed = false;
	const messageRows = await getMessageRows(
		tx.objectStore("messages"),
		messageId,
		chatId,
	);
	for (const existing of messageRows) {
		if (existing.status === "deleted") continue;
		if (sameReactions(existing.reactions, reactions)) continue;
		changed = true;
		await tx.objectStore("messages").put({
			...existing,
			reactions,
			_updatedAt: new Date().toISOString(),
		});
	}
	const threadRows = await getThreadRows(
		tx.objectStore("threadMessages"),
		messageId,
		chatId,
	);
	for (const existing of threadRows) {
		if (existing.status === "deleted") continue;
		if (sameReactions(existing.reactions, reactions)) continue;
		changed = true;
		await tx.objectStore("threadMessages").put({
			...existing,
			reactions,
			_updatedAt: new Date().toISOString(),
		});
	}
	await tx.done;
	if (changed) notify();
}

import type { StoredThreadStatus } from "@fastchat/shared/types/storage";
import type { IDBPDatabase } from "idb";
import type { Message, MessageDeliveryStatus } from "../types/api.ts";
import { compareByCreatedAt } from "../utils/ordering.ts";
import { getDB } from "./init.ts";
import {
	dropReplacedLocalFileUrls,
	releaseLocalFileUrls,
} from "./localFileUrls.ts";
import { dropDecryptedFiles } from "./messagesRepo.ts";
import { notify } from "./notify.ts";
import type { FCSchema, OptimisticTx, StoredThreadMessage } from "./schema.ts";
import { threadMessageKey } from "./schema.ts";

async function findThreadRowByAnyId(
	db: IDBPDatabase<FCSchema>,
	messageId: string,
	chatId?: string,
): Promise<StoredThreadMessage | undefined> {
	const rows = await db.getAllFromIndex("threadMessages", "id", messageId);
	return chatId === undefined
		? rows[0]
		: rows.find((row) => row.chatId === chatId);
}

export type { StoredThreadStatus } from "@fastchat/shared/types/storage";

// unionReadBy merges the readers of the stored row and the incoming
// record: either side may carry readers the other one missed (delta
// replay vs SSE event arriving in any order), and picking one side
// would silently drop read receipts.
function unionReadBy(
	existing: string[] | undefined,
	incoming: string[] | undefined,
): string[] | undefined {
	if (
		(existing === undefined || existing.length === 0) &&
		(incoming === undefined || incoming.length === 0)
	) {
		return incoming;
	}
	return [...new Set([...(existing ?? []), ...(incoming ?? [])])];
}

function stamp(
	msg: Message,
	status: StoredThreadStatus,
	threadId: string,
): StoredThreadMessage {
	return {
		...msg,
		threadId,
		status,
		_updatedAt: new Date().toISOString(),
	};
}

// buildUpsertedRow is the row merge shared by upsert and upsertInTx (same
// WHY as messagesRepo.buildUpsertedRow): the local queued/failed status and
// already-read receipts survive replays, the first createdAt wins.
function buildUpsertedRow(
	existing: StoredThreadMessage | undefined,
	message: Message,
	threadId: string,
	status?: StoredThreadStatus,
): StoredThreadMessage {
	const createdAt = existing?.createdAt ?? message.createdAt;
	const resolvedStatus =
		status ??
		(existing !== undefined &&
		(existing.status === "queued" || existing.status === "failed")
			? existing.status
			: "sent");
	const deliveryStatus =
		existing?.deliveryStatus === "read"
			? "read"
			: (message.deliveryStatus ?? existing?.deliveryStatus);
	const readBy = unionReadBy(existing?.readBy, message.readBy);
	const viewCount = Math.max(existing?.viewCount ?? 0, message.viewCount ?? 0);

	return {
		...stamp(message, resolvedStatus, threadId),
		createdAt,
		deliveryStatus,
		readBy,
		viewCount: viewCount > 0 ? viewCount : undefined,
	};
}

export const threadMessagesRepo = {
	async removeByChat(chatId: string): Promise<void> {
		const db = await getDB();
		const tx = db.transaction("threadMessages", "readwrite");
		const files: StoredThreadMessage["files"][] = [];
		let cursor = await tx.store.index("chatId").openCursor(chatId);
		while (cursor !== null) {
			files.push(cursor.value.files);
			releaseLocalFileUrls(cursor.value.files);
			await cursor.delete();
			cursor = await cursor.continue();
		}
		await tx.done;
		for (const messageFiles of files) {
			await dropDecryptedFiles(messageFiles);
		}
		notify();
	},

	async getByThread(threadId: string): Promise<StoredThreadMessage[]> {
		const db = await getDB();
		const all = await db.getAllFromIndex(
			"threadMessages",
			"threadId",
			threadId,
		);
		return all.sort((a, b) =>
			compareByCreatedAt(a.createdAt, b.createdAt, a.id, b.id),
		);
	},

	async getById(
		threadId: string,
		messageId: string,
	): Promise<StoredThreadMessage | undefined> {
		const db = await getDB();
		return db.get("threadMessages", threadMessageKey(threadId, messageId));
	},

	async getByIdAny(
		messageId: string,
		chatId?: string,
	): Promise<StoredThreadMessage | undefined> {
		const db = await getDB();
		return findThreadRowByAnyId(db, messageId, chatId);
	},

	async upsert(
		message: Message,
		threadId: string,
		status?: StoredThreadStatus,
	): Promise<void> {
		const db = await getDB();
		const existing = await db.get(
			"threadMessages",
			threadMessageKey(threadId, message.id),
		);
		await db.put(
			"threadMessages",
			buildUpsertedRow(existing, message, threadId, status),
		);
		// Revoke after the commit, like messagesRepo: a failed write must not
		// leave the stored row pointing at a dead preview URL.
		dropReplacedLocalFileUrls(existing?.files, message.files);
		notify();
	},

	// upsertInTx writes the row inside the caller's OptimisticTx (same
	// contract as messagesRepo.upsertInTx): no notify() and no URL revocation
	// here, the writer does both after tx.done. Returns the previous row.
	async upsertInTx(
		tx: OptimisticTx,
		message: Message,
		threadId: string,
		status?: StoredThreadStatus,
	): Promise<StoredThreadMessage | undefined> {
		const store = tx.objectStore("threadMessages");
		const existing = await store.get(threadMessageKey(threadId, message.id));
		await store.put(buildUpsertedRow(existing, message, threadId, status));
		return existing;
	},

	async updateReactions(
		threadId: string,
		messageId: string,
		reactions: Message["reactions"],
	): Promise<void> {
		const db = await getDB();
		const existing = await db.get(
			"threadMessages",
			threadMessageKey(threadId, messageId),
		);
		if (existing === undefined || existing.threadId !== threadId) return;
		await db.put("threadMessages", {
			...existing,
			reactions,
			_updatedAt: new Date().toISOString(),
		});
		notify();
	},

	async upsertMany(
		messages: Message[],
		threadId: string,
		status: StoredThreadStatus = "sent",
	): Promise<void> {
		if (messages.length === 0) return;
		const db = await getDB();
		const tx = db.transaction("threadMessages", "readwrite");
		const replaced: Array<{
			previous: Message["files"];
			next: Message["files"];
		}> = [];
		for (const m of messages) {
			const existing = await tx.store.get(threadMessageKey(threadId, m.id));
			const createdAt = existing?.createdAt ?? m.createdAt;
			const deliveryStatus =
				existing?.deliveryStatus === "read"
					? "read"
					: (m.deliveryStatus ?? existing?.deliveryStatus);
			const readBy = unionReadBy(existing?.readBy, m.readBy);
			const viewCount = Math.max(existing?.viewCount ?? 0, m.viewCount ?? 0);
			replaced.push({ previous: existing?.files, next: m.files });
			await tx.store.put({
				...stamp(m, status, threadId),
				createdAt,
				deliveryStatus,
				readBy,
				viewCount: viewCount > 0 ? viewCount : undefined,
			});
		}
		await tx.done;
		for (const row of replaced) {
			dropReplacedLocalFileUrls(row.previous, row.next);
		}
		notify();
	},

	async applyDelete(threadId: string, messageId: string): Promise<void> {
		const db = await getDB();
		const key = threadMessageKey(threadId, messageId);
		const existing = await db.get("threadMessages", key);
		if (existing === undefined || existing.threadId !== threadId) {
			notify();
			return;
		}
		// The tombstone is hidden by the UI, so its local previews are dead
		// references from this point on. Release them after the write, so a
		// failed put cannot leave the stored row pointing at a revoked URL.
		await db.put("threadMessages", {
			...existing,
			status: "deleted",
			files: undefined,
		});
		releaseLocalFileUrls(existing.files);
		await dropDecryptedFiles(existing.files);
		notify();
	},

	async remove(threadId: string, messageId: string): Promise<void> {
		const db = await getDB();
		const key = threadMessageKey(threadId, messageId);
		const existing = await db.get("threadMessages", key);
		if (existing !== undefined && existing.threadId === threadId) {
			await db.delete("threadMessages", key);
			releaseLocalFileUrls(existing.files);
			await dropDecryptedFiles(existing.files);
			notify();
		}
	},

	// applyDeleteInTx / removeInTx are the OptimisticTx variants of applyDelete
	// and remove (same guards, no notify/URL work): the writer runs the
	// post-commit effects after tx.done. They return the previous attachments
	// so the writer can release them only once the commit is durable.
	async applyDeleteInTx(
		tx: OptimisticTx,
		threadId: string,
		messageId: string,
	): Promise<{ files: StoredThreadMessage["files"] }> {
		const store = tx.objectStore("threadMessages");
		const key = threadMessageKey(threadId, messageId);
		const existing = await store.get(key);
		if (existing === undefined || existing.threadId !== threadId) {
			return { files: undefined };
		}
		await store.put({
			...existing,
			status: "deleted",
			files: undefined,
		});
		return { files: existing.files };
	},

	async removeInTx(
		tx: OptimisticTx,
		threadId: string,
		messageId: string,
	): Promise<{ files: StoredThreadMessage["files"] }> {
		const store = tx.objectStore("threadMessages");
		const key = threadMessageKey(threadId, messageId);
		const existing = await store.get(key);
		if (existing === undefined || existing.threadId !== threadId) {
			return { files: undefined };
		}
		await store.delete(key);
		return { files: existing.files };
	},

	async markStatus(
		threadId: string,
		messageId: string,
		status: StoredThreadStatus,
	): Promise<void> {
		const db = await getDB();
		const key = threadMessageKey(threadId, messageId);
		const existing = await db.get("threadMessages", key);
		if (existing === undefined || existing.threadId !== threadId) return;
		await db.put("threadMessages", { ...existing, status });
		notify();
	},

	async updateDeliveryStatus(
		messageId: string,
		deliveryStatus: MessageDeliveryStatus,
		readBy?: string[],
		chatId?: string,
	): Promise<void> {
		const db = await getDB();
		const rows = await db.getAllFromIndex("threadMessages", "id", messageId);
		let changed = false;
		for (const existing of rows) {
			if (chatId !== undefined && existing.chatId !== chatId) continue;
			const updated: StoredThreadMessage = {
				...existing,
				deliveryStatus,
				_updatedAt: new Date().toISOString(),
			};
			if (readBy !== undefined) {
				updated.readBy = readBy;
			}
			await db.put("threadMessages", updated);
			changed = true;
		}
		if (changed) notify();
	},

	async updateViewCount(
		messageId: string,
		viewCount: number,
		chatId?: string,
	): Promise<void> {
		const db = await getDB();
		const rows = await db.getAllFromIndex("threadMessages", "id", messageId);
		let changed = false;
		for (const existing of rows) {
			if (chatId !== undefined && existing.chatId !== chatId) continue;
			if ((existing.viewCount ?? 0) >= viewCount) continue;
			await db.put("threadMessages", {
				...existing,
				viewCount,
				_updatedAt: new Date().toISOString(),
			});
			changed = true;
		}
		if (changed) notify();
	},

	async markAsRead(messageIds: string[], chatId?: string): Promise<void> {
		if (messageIds.length === 0) return;
		const db = await getDB();
		const tx = db.transaction("threadMessages", "readwrite");
		for (const id of messageIds) {
			const rows = await tx.store.index("id").getAll(id);
			for (const existing of rows) {
				if (chatId !== undefined && existing.chatId !== chatId) continue;
				await tx.store.put({
					...existing,
					deliveryStatus: "read",
					_updatedAt: new Date().toISOString(),
				});
			}
		}
		await tx.done;
		notify();
	},
};

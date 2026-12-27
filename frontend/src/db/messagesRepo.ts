import type { StoredStatus } from "@fastchat/shared/types/storage";
import type { IDBPDatabase } from "idb";
import type { Message, MessageDeliveryStatus } from "../types/api.ts";
import { compareByCreatedAt } from "../utils/ordering.ts";
import { decryptedFilesRepo } from "./decryptedFilesRepo.ts";
import { getDB } from "./init.ts";
import {
	dropReplacedLocalFileUrls,
	releaseLocalFileUrls,
} from "./localFileUrls.ts";
import { notify } from "./notify.ts";
import type { FCSchema, OptimisticTx, StoredMessage } from "./schema.ts";
import { messageKey } from "./schema.ts";

// findByAnyId resolves a message id without a chat only when the caller has
// no chat context (legacy call sites/tests). Prefer chatId: the server allows
// the same message id in different chats.
async function findByAnyId(
	db: IDBPDatabase<FCSchema>,
	messageId: string,
	chatId?: string,
): Promise<StoredMessage | undefined> {
	if (chatId !== undefined) {
		return db.get("messages", messageKey(chatId, messageId));
	}
	const rows = await db.getAllFromIndex("messages", "id", messageId);
	return rows[0];
}

export type { StoredStatus } from "@fastchat/shared/types/storage";

function stamp(message: Message, status: StoredStatus): StoredMessage {
	return { ...message, status, _updatedAt: new Date().toISOString() };
}

// buildUpsertedRow is the row merge shared by upsert and upsertInTx: a queued
// or failed row keeps its local status against replays, an already-read row
// keeps its receipts, and the first createdAt wins. One function so the two
// write paths cannot diverge.
function buildUpsertedRow(
	existing: StoredMessage | undefined,
	message: Message,
	status?: StoredStatus,
): StoredMessage {
	const createdAt = existing?.createdAt ?? message.createdAt;
	const resolvedStatus =
		status ??
		(existing !== undefined &&
		(existing.status === "queued" || existing.status === "failed")
			? existing.status
			: "sent");

	// Preserve existing delivery status if it's already "read" (immutable state)
	const deliveryStatus =
		existing?.deliveryStatus === "read"
			? "read"
			: (message.deliveryStatus ?? existing?.deliveryStatus);

	// Preserve existing readBy list if we already have one
	const readBy =
		existing?.readBy && existing.readBy.length > 0
			? existing.readBy
			: message.readBy;

	const viewCount = Math.max(existing?.viewCount ?? 0, message.viewCount ?? 0);

	return {
		...stamp(message, resolvedStatus),
		createdAt,
		deliveryStatus,
		readBy,
		viewCount: viewCount > 0 ? viewCount : undefined,
	};
}

// A deleted message must not leave its decrypted attachments on disk: the
// bytes are the plaintext of an E2EE file, and "delete" is expected to remove
// them. The cache key embeds the file key, so removal is by URL prefix.
// Exported for the atomic delete writer, which runs this after tx.done.
export async function dropDecryptedFiles(
	files: StoredMessage["files"],
): Promise<void> {
	for (const file of files ?? []) {
		await decryptedFilesRepo.removeByFileUrl(file.url).catch(() => {});
	}
}

export const messagesRepo = {
	async getByChat(chatId: string): Promise<StoredMessage[]> {
		const db = await getDB();
		const all = await db.getAllFromIndex("messages", "chatId", chatId);

		return all.sort((a, b) =>
			compareByCreatedAt(a.createdAt, b.createdAt, a.id, b.id),
		);
	},

	async getWindowByChat(
		chatId: string,
		limit: number,
	): Promise<StoredMessage[]> {
		if (limit <= 0) return [];
		const all = await this.getByChat(chatId);
		return all.slice(-limit);
	},

	async getOlderByChat(
		chatId: string,
		beforeCreatedAt: string,
		beforeId: string,
		limit: number,
	): Promise<StoredMessage[]> {
		if (limit <= 0) return [];
		const older = (await this.getByChat(chatId)).filter(
			(m) =>
				m.createdAt < beforeCreatedAt ||
				(m.createdAt === beforeCreatedAt && m.id < beforeId),
		);
		return older.slice(-limit);
	},

	async getAll(): Promise<StoredMessage[]> {
		const db = await getDB();
		return db.getAll("messages");
	},

	async getById(
		chatId: string,
		messageId: string,
	): Promise<StoredMessage | undefined> {
		const db = await getDB();
		return db.get("messages", messageKey(chatId, messageId));
	},

	async getByIdAny(
		messageId: string,
		chatId?: string,
	): Promise<StoredMessage | undefined> {
		const db = await getDB();
		return findByAnyId(db, messageId, chatId);
	},

	async upsert(message: Message, status?: StoredStatus): Promise<void> {
		const db = await getDB();
		const existing = await db.get(
			"messages",
			messageKey(message.chatId, message.id),
		);
		await db.put("messages", buildUpsertedRow(existing, message, status));
		// The server copy replaces the optimistic row: revoke its local preview
		// URLs only after the write committed, so a failed put cannot leave the
		// stored row pointing at a revoked URL.
		dropReplacedLocalFileUrls(existing?.files, message.files);
		notify();
	},

	// upsertInTx writes the row inside the caller's OptimisticTx (atomic
	// send/edit: row + staged blobs + outbox op commit together). It performs
	// no notify() and no URL revocation: the orchestrating writer does both
	// after tx.done, so an abort cannot leave the row pointing at revoked URLs.
	// Returns the previous row so the writer can revoke after the commit.
	async upsertInTx(
		tx: OptimisticTx,
		message: Message,
		status?: StoredStatus,
	): Promise<StoredMessage | undefined> {
		const store = tx.objectStore("messages");
		const existing = await store.get(messageKey(message.chatId, message.id));
		await store.put(buildUpsertedRow(existing, message, status));
		return existing;
	},

	async updateReactions(
		chatId: string,
		messageId: string,
		reactions: Message["reactions"],
	): Promise<void> {
		const db = await getDB();
		const existing = await db.get("messages", messageKey(chatId, messageId));
		if (existing === undefined || existing.chatId !== chatId) return;
		await db.put("messages", {
			...existing,
			reactions,
			_updatedAt: new Date().toISOString(),
		});
		notify();
	},

	async upsertMany(
		messages: Message[],
		status: StoredStatus = "sent",
	): Promise<void> {
		if (messages.length === 0) return;
		const db = await getDB();
		const tx = db.transaction("messages", "readwrite");
		const replaced: Array<{
			previous: Message["files"];
			next: Message["files"];
		}> = [];
		for (const m of messages) {
			const existing = await tx.store.get(messageKey(m.chatId, m.id));
			const createdAt = existing?.createdAt ?? m.createdAt;

			// Preserve existing delivery status if it's already "read" (immutable state)
			const deliveryStatus =
				existing?.deliveryStatus === "read"
					? "read"
					: (m.deliveryStatus ?? existing?.deliveryStatus);

			// Preserve existing readBy list if we already have one
			const readBy =
				existing?.readBy && existing.readBy.length > 0
					? existing.readBy
					: m.readBy;

			const viewCount = Math.max(existing?.viewCount ?? 0, m.viewCount ?? 0);
			const stored: StoredMessage = {
				...stamp(m, status),
				createdAt,
				deliveryStatus,
				readBy,
				viewCount: viewCount > 0 ? viewCount : undefined,
			};
			replaced.push({ previous: existing?.files, next: m.files });
			await tx.store.put(stored);
		}
		await tx.done;
		for (const row of replaced) {
			dropReplacedLocalFileUrls(row.previous, row.next);
		}
		notify();
	},

	async applyDelete(chatId: string, messageId: string): Promise<void> {
		const db = await getDB();
		const existing = await db.get("messages", messageKey(chatId, messageId));
		if (existing === undefined) {
			notify();
			return;
		}
		if (existing.chatId !== chatId) {
			notify();
			return;
		}
		// Preserve the row but mark it as locally deleted so the
		// server-side edit/delete delta can still override it. The
		// UI filters on status === "deleted" to hide these. The local
		// previews are hidden with it, so release them after the write: a
		// failed put must not leave the row pointing at a revoked URL.
		await db.put("messages", {
			...existing,
			status: "deleted",
			files: undefined,
		});
		releaseLocalFileUrls(existing.files);
		await dropDecryptedFiles(existing.files);
		notify();
	},

	async remove(chatId: string, messageId: string): Promise<void> {
		const db = await getDB();
		const key = messageKey(chatId, messageId);
		const existing = await db.get("messages", key);
		if (existing !== undefined && existing.chatId === chatId) {
			await db.delete("messages", key);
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
		chatId: string,
		messageId: string,
	): Promise<{ files: StoredMessage["files"] }> {
		const store = tx.objectStore("messages");
		const key = messageKey(chatId, messageId);
		const existing = await store.get(key);
		if (existing === undefined || existing.chatId !== chatId) {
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
		chatId: string,
		messageId: string,
	): Promise<{ files: StoredMessage["files"] }> {
		const store = tx.objectStore("messages");
		const key = messageKey(chatId, messageId);
		const existing = await store.get(key);
		if (existing === undefined || existing.chatId !== chatId) {
			return { files: undefined };
		}
		await store.delete(key);
		return { files: existing.files };
	},

	async markStatus(
		chatId: string,
		messageId: string,
		status: StoredStatus,
	): Promise<void> {
		const db = await getDB();
		const key = messageKey(chatId, messageId);
		const existing = await db.get("messages", key);
		if (existing === undefined || existing.chatId !== chatId) return;
		await db.put("messages", { ...existing, status });
		notify();
	},

	async removeByChat(chatId: string): Promise<void> {
		const db = await getDB();
		const tx = db.transaction("messages", "readwrite");
		const files: StoredMessage["files"][] = [];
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

	async getPending(): Promise<StoredMessage[]> {
		const db = await getDB();
		const queued = await db.getAllFromIndex("messages", "status", "queued");
		return queued;
	},

	async updateDeliveryStatus(
		messageId: string,
		deliveryStatus: MessageDeliveryStatus,
		readBy?: string[],
		chatId?: string,
	): Promise<void> {
		const db = await getDB();
		const existing = await findByAnyId(db, messageId, chatId);
		if (existing === undefined) return;
		if (chatId !== undefined && existing.chatId !== chatId) return;
		const updated: StoredMessage = {
			...existing,
			deliveryStatus,
			_updatedAt: new Date().toISOString(),
		};
		if (readBy !== undefined) {
			updated.readBy = readBy;
		}
		await db.put("messages", updated);
		notify();
	},

	async updateViewCount(
		messageId: string,
		viewCount: number,
		chatId?: string,
	): Promise<void> {
		const db = await getDB();
		const existing = await findByAnyId(db, messageId, chatId);
		if (existing === undefined) return;
		if ((existing.viewCount ?? 0) >= viewCount) return;
		await db.put("messages", {
			...existing,
			viewCount,
			_updatedAt: new Date().toISOString(),
		});
		notify();
	},

	async markAsRead(messageIds: string[], chatId?: string): Promise<void> {
		if (messageIds.length === 0) return;
		const db = await getDB();
		const tx = db.transaction("messages", "readwrite");
		for (const id of messageIds) {
			const rows =
				chatId === undefined
					? await tx.store.index("id").getAll(id)
					: [await tx.store.get(messageKey(chatId, id))].filter(
							(row): row is StoredMessage => row !== undefined,
						);
			for (const existing of rows) {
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

	async getReadMessageIds(): Promise<string[]> {
		const db = await getDB();
		const all = await db.getAll("messages");
		return all.filter((m) => m.deliveryStatus === "read").map((m) => m.id);
	},
};

import { getDB } from "./init.ts";
import { notify } from "./notify.ts";
import type { OptimisticTx, PendingBlob } from "./schema.ts";

export const pendingBlobsRepo = {
	async put(blob: PendingBlob): Promise<void> {
		const db = await getDB();
		await db.put("pendingBlobs", blob);
	},

	// putManyInTx stages blobs inside the caller's OptimisticTx so they commit
	// together with the message row and the outbox op (no notify: the atomic
	// writer notifies once after tx.done).
	async putManyInTx(tx: OptimisticTx, blobs: PendingBlob[]): Promise<void> {
		await Promise.all(
			blobs.map((blob) => tx.objectStore("pendingBlobs").put(blob)),
		);
	},

	async listIds(): Promise<string[]> {
		const db = await getDB();
		return db.getAllKeys("pendingBlobs");
	},

	async get(id: string): Promise<PendingBlob | undefined> {
		const db = await getDB();
		return db.get("pendingBlobs", id);
	},

	async delete(id: string): Promise<void> {
		const db = await getDB();
		await db.delete("pendingBlobs", id);
		notify();
	},

	async deleteMany(ids: string[]): Promise<void> {
		if (ids.length === 0) return;
		const db = await getDB();
		const tx = db.transaction("pendingBlobs", "readwrite");
		await Promise.all(ids.map((id) => tx.store.delete(id)));
		await tx.done;
		notify();
	},

	// deleteManyInTx drops staged blobs inside the caller's OptimisticTx
	// (cancelling a queued send/edit removes its blobs together with the row
	// and the op, instead of in three separate steps).
	async deleteManyInTx(tx: OptimisticTx, ids: string[]): Promise<void> {
		if (ids.length === 0) return;
		await Promise.all(
			ids.map((id) => tx.objectStore("pendingBlobs").delete(id)),
		);
	},
};

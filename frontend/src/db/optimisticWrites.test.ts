import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "../types/api.ts";
import { getDB, setActiveAccountKey } from "./init.ts";
import { messagesRepo } from "./messagesRepo.ts";
import { metaRepo } from "./metaRepo.ts";
import {
	ensureOptimisticOrphanSweep,
	sweepUnreferencedPendingBlobs,
	writeOptimisticDelete,
	writeOptimisticMessage,
} from "./optimisticWrites.ts";
import { outboxRepo } from "./outboxRepo.ts";
import { pendingBlobsRepo } from "./pendingBlobsRepo.ts";
import type { OutboxOpDelete, OutboxOpEdit, OutboxOpSend } from "./schema.ts";
import { threadMessagesRepo } from "./threadMessagesRepo.ts";
import { threadsRepo } from "./threadsRepo.ts";

const NOW = "2026-12-10T10:00:00.000Z";

function message(overrides: Partial<Message> = {}): Message {
	return {
		id: "m1",
		chatId: "c1",
		fromId: "alice:test",
		fromNick: "alice",
		text: "hello",
		createdAt: NOW,
		...overrides,
	};
}

function stagedBlob(id: string) {
	return {
		id,
		blob: new Blob([`bytes-${id}`]),
		name: `${id}.txt`,
		mimeType: "text/plain",
		size: 7,
		plaintextHash: `hash-${id}`,
		encrypted: true as const,
	};
}

function sendOp(overrides: Partial<OutboxOpSend> = {}): OutboxOpSend {
	return {
		kind: "send",
		opId: "op1",
		chatId: "c1",
		msgId: "m1",
		text: "hello",
		pendingFileClientIds: ["b1"],
		createdAt: NOW,
		attempts: 0,
		...overrides,
	};
}

function editOp(overrides: Partial<OutboxOpEdit> = {}): OutboxOpEdit {
	return {
		kind: "edit",
		opId: "op-edit-1",
		chatId: "c1",
		messageId: "m1",
		text: "edited",
		pendingFileClientIds: ["b2"],
		keptFileIds: [],
		filesToRemove: [],
		clientEditedAt: NOW,
		createdAt: NOW,
		attempts: 0,
		...overrides,
	};
}

function deleteOp(overrides: Partial<OutboxOpDelete> = {}): OutboxOpDelete {
	return {
		kind: "delete",
		opId: "op-del-1",
		chatId: "c1",
		messageId: "m1",
		createdAt: NOW,
		attempts: 0,
		...overrides,
	};
}

beforeEach(() => {
	setActiveAccountKey("alice:test");
	vi.restoreAllMocks();
});

describe("writeOptimisticMessage", () => {
	it("writes the row, staged blobs and outbox op together", async () => {
		await writeOptimisticMessage({
			message: message(),
			storageThreadId: undefined,
			status: "queued",
			blobs: [stagedBlob("b1")],
			op: sendOp(),
		});

		const stored = await messagesRepo.getById("c1", "m1");
		expect(stored?.status).toBe("queued");
		expect(stored?.text).toBe("hello");
		expect(await pendingBlobsRepo.get("b1")).toBeDefined();
		expect(await outboxRepo.list()).toHaveLength(1);
	});

	it("bumps the thread counter in the same transaction for thread sends", async () => {
		await threadsRepo.upsert({
			id: "t1",
			chatId: "c1",
			parentMessageId: "p1",
			parentMessageText: "parent",
			parentMessageFrom: "alice:test",
			createdAt: NOW,
			messageCount: 2,
		});

		await writeOptimisticMessage({
			message: message(),
			storageThreadId: "t1",
			status: "queued",
			blobs: [],
			op: sendOp({ threadId: "t1", pendingFileClientIds: [] }),
			bumpThreadCount: true,
		});

		expect((await threadMessagesRepo.getById("t1", "m1"))?.status).toBe(
			"queued",
		);
		expect((await threadsRepo.getById("t1"))?.messageCount).toBe(3);
		expect(await outboxRepo.list()).toHaveLength(1);
	});

	it("rolls back the row and blobs when the outbox write fails (send)", async () => {
		vi.spyOn(outboxRepo, "enqueueInTx").mockRejectedValueOnce(
			new Error("outbox put failed"),
		);

		await expect(
			writeOptimisticMessage({
				message: message(),
				storageThreadId: undefined,
				status: "queued",
				blobs: [stagedBlob("b1")],
				op: sendOp(),
			}),
		).rejects.toThrow("outbox put failed");

		// Nothing persisted: the user still sees the pre-send state.
		expect(await messagesRepo.getByChat("c1")).toEqual([]);
		expect(await outboxRepo.list()).toEqual([]);
		const db = await getDB();
		expect(await db.getAll("pendingBlobs")).toEqual([]);
	});

	it("rolls back the edit row and op when a blob write fails (thread edit)", async () => {
		await threadsRepo.upsert({
			id: "t1",
			chatId: "c1",
			parentMessageId: "p1",
			parentMessageText: "parent",
			parentMessageFrom: "alice:test",
			createdAt: NOW,
			messageCount: 1,
		});
		await writeOptimisticMessage({
			message: message(),
			storageThreadId: "t1",
			status: "sent",
			blobs: [],
			op: sendOp({ threadId: "t1", pendingFileClientIds: [] }),
			bumpThreadCount: false,
		});
		// The send reached the server: only the row stays, the op is gone.
		for (const op of await outboxRepo.list()) {
			await outboxRepo.remove(op.opId);
		}

		vi.spyOn(pendingBlobsRepo, "putManyInTx").mockRejectedValueOnce(
			new Error("blob put failed"),
		);

		await expect(
			writeOptimisticMessage({
				message: message({ text: "edited", editedAt: NOW }),
				storageThreadId: "t1",
				status: "sent",
				blobs: [stagedBlob("b2")],
				op: editOp({ threadId: "t1" }),
			}),
		).rejects.toThrow("blob put failed");

		// The delivered row is untouched and no edit op or blob leaked.
		const stored = await threadMessagesRepo.getById("t1", "m1");
		expect(stored?.text).toBe("hello");
		expect(stored?.editedAt).toBeUndefined();
		expect(await outboxRepo.list()).toEqual([]);
		const db = await getDB();
		expect(await db.getAll("pendingBlobs")).toEqual([]);
		// The thread counter is not bumped by edits either.
		expect((await threadsRepo.getById("t1"))?.messageCount).toBe(1);
	});
});

describe("writeOptimisticDelete", () => {
	it("tombstones the row and enqueues the delete op together", async () => {
		await writeOptimisticMessage({
			message: message(),
			storageThreadId: undefined,
			status: "sent",
			blobs: [],
			op: sendOp({ pendingFileClientIds: [] }),
		});
		for (const op of await outboxRepo.list()) {
			await outboxRepo.remove(op.opId);
		}

		await writeOptimisticDelete({
			chatId: "c1",
			messageId: "m1",
			storageThreadId: undefined,
			mode: "tombstone",
			op: deleteOp(),
			cancelOpIds: [],
			cancelBlobIds: [],
		});

		expect((await messagesRepo.getById("c1", "m1"))?.status).toBe("deleted");
		const ops = await outboxRepo.list();
		expect(ops.map((o) => o.kind)).toEqual(["delete"]);
	});

	it("rolls back the tombstone when the delete enqueue fails", async () => {
		await writeOptimisticMessage({
			message: message(),
			storageThreadId: undefined,
			status: "sent",
			blobs: [],
			op: sendOp({ pendingFileClientIds: [] }),
		});
		for (const op of await outboxRepo.list()) {
			await outboxRepo.remove(op.opId);
		}

		vi.spyOn(outboxRepo, "enqueueInTx").mockRejectedValueOnce(
			new Error("outbox put failed"),
		);

		await expect(
			writeOptimisticDelete({
				chatId: "c1",
				messageId: "m1",
				storageThreadId: undefined,
				mode: "tombstone",
				op: deleteOp(),
				cancelOpIds: [],
				cancelBlobIds: [],
			}),
		).rejects.toThrow("outbox put failed");

		expect((await messagesRepo.getById("c1", "m1"))?.status).toBe("sent");
		expect(await outboxRepo.list()).toEqual([]);
	});
});

describe("orphan sweep", () => {
	it("deletes blobs referenced by no outbox op and leaves queued rows alone", async () => {
		await pendingBlobsRepo.put(stagedBlob("keep"));
		await outboxRepo.enqueue(sendOp({ pendingFileClientIds: ["keep"] }));
		await pendingBlobsRepo.put(stagedBlob("orphan"));
		// A queued row without an op: it may have been delivered already
		// with only the status write lost, so the sweep must not touch it.
		await messagesRepo.upsert(message({ id: "m-orphan" }), "queued");

		const { removed } = await sweepUnreferencedPendingBlobs();

		expect(removed).toBe(1);
		expect(await pendingBlobsRepo.get("orphan")).toBeUndefined();
		expect(await pendingBlobsRepo.get("keep")).toBeDefined();
		expect(await messagesRepo.getById("c1", "m-orphan")).toBeDefined();
		expect(await outboxRepo.list()).toHaveLength(1);
	});

	it("runs once behind a meta version flag", async () => {
		await pendingBlobsRepo.put(stagedBlob("orphan"));

		const first = await ensureOptimisticOrphanSweep();
		expect(first.skipped).toBe(false);
		expect(first.removed).toBe(1);
		expect(await metaRepo.get("optimisticOrphanSweep.v1")).toBe(true);

		// A blob staged after the sweep must survive later startups.
		await pendingBlobsRepo.put(stagedBlob("later"));
		const second = await ensureOptimisticOrphanSweep();
		expect(second.skipped).toBe(true);
		expect(await pendingBlobsRepo.get("later")).toBeDefined();
	});
});

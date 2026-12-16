/* eslint-disable max-lines -- one contract suite covers the whole in-memory StoragePort. */
// biome-ignore-all lint/suspicious/useAwait: test transaction callbacks mirror async port methods.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { configureShared, resetShared } from "../runtime.ts";
import {
	sweepUnreferencedPendingBlobs,
	writeOptimisticMessage,
} from "../storage/optimisticWrites.ts";
import type { Message } from "../types/api.ts";
import { createInMemoryStorage } from "./inMemoryStorage.ts";

function setup() {
	const storage = createInMemoryStorage();
	const notify = vi.fn();
	configureShared({
		storage,
		changes: { notify },
		fileLifecycle: {
			dropReplacedLocalFileUrls: vi.fn(),
			releaseLocalFileUrls: vi.fn(),
			dropDecryptedFiles: vi.fn(async () => {}),
		},
	});
	return { storage, notify };
}

beforeEach(() => {
	resetShared();
});

describe("in-memory StoragePort contract", () => {
	it("commits optimistic row, blobs and outbox together", async () => {
		const { storage, notify } = setup();
		storage.setActiveAccountKey("alice:test");

		await writeOptimisticMessage({
			message: {
				id: "m1",
				chatId: "c1",
				fromId: "alice:test",
				fromNick: "alice",
				text: "hello",
				createdAt: "2026-01-01T00:00:00.000Z",
			},
			storageThreadId: undefined,
			status: "queued",
			blobs: [
				{
					id: "b1",
					blob: new Blob(["x"]),
					name: "a.txt",
					mimeType: "text/plain",
					size: 1,
				},
			],
			op: {
				kind: "send",
				opId: "op1",
				chatId: "c1",
				msgId: "m1",
				text: "hello",
				pendingFileClientIds: ["b1"],
				createdAt: "2026-01-01T00:00:00.000Z",
				attempts: 0,
			},
		});

		expect((await storage.messages.getById("c1", "m1"))?.status).toBe("queued");
		expect(await storage.pendingBlobs.get("b1")).toBeDefined();
		expect((await storage.outbox.list()).map((op) => op.opId)).toEqual(["op1"]);
		expect(notify).toHaveBeenCalledTimes(1);
	});

	it("rolls back the whole transaction when the writer throws", async () => {
		const { storage } = setup();
		storage.setActiveAccountKey("alice:test");
		await storage.messages.upsert({
			id: "m1",
			chatId: "c1",
			fromId: "alice:test",
			fromNick: "alice",
			text: "old",
			createdAt: "2026-01-01T00:00:00.000Z",
		});

		await expect(
			storage.runReadWriteTx(["messages", "outbox"], async (tx) => {
				await tx.upsertMessage(
					{
						id: "m1",
						chatId: "c1",
						fromId: "alice:test",
						fromNick: "alice",
						text: "new",
						createdAt: "2026-01-01T00:00:00.000Z",
					},
					"queued",
				);
				throw new Error("boom");
			}),
		).rejects.toThrow("boom");

		expect((await storage.messages.getById("c1", "m1"))?.text).toBe("old");
	});

	it("isolates accounts and guards the orphan sweep against account switches", async () => {
		const { storage } = setup();
		storage.setActiveAccountKey("alice:test");
		await storage.pendingBlobs.put({
			id: "orphan-a",
			blob: new Blob(["a"]),
			name: "a",
			mimeType: "text/plain",
			size: 1,
		});
		expect(await sweepUnreferencedPendingBlobs()).toEqual({ removed: 1 });

		// A switch after the first read must abort instead of deleting from
		// whatever account became active.
		const originalList = storage.outbox.list.bind(storage.outbox);
		let calls = 0;
		storage.outbox.list = async () => {
			calls += 1;
			if (calls === 1) storage.setActiveAccountKey("bob:test");
			return originalList();
		};
		storage.setActiveAccountKey("alice:test");
		await storage.pendingBlobs.put({
			id: "orphan-b",
			blob: new Blob(["b"]),
			name: "b",
			mimeType: "text/plain",
			size: 1,
		});
		await expect(sweepUnreferencedPendingBlobs()).rejects.toThrow(
			"sync account changed",
		);
		storage.setActiveAccountKey("bob:test");
		expect(await storage.pendingBlobs.listIds()).toEqual([]);
		storage.setActiveAccountKey("alice:test");
		expect(await storage.pendingBlobs.listIds()).toContain("orphan-b");
	});
});

describe("in-memory StoragePort fidelity", () => {
	it("keeps web merge semantics for pins, receipts and member presence", async () => {
		const { storage } = setup();
		storage.setActiveAccountKey("alice:test");
		await storage.chats.upsert({
			id: "c1",
			type: "group",
			name: "g",
			ownerId: "alice:test",
			members: [
				{ id: "alice:test", nick: "alice", online: true },
				{ id: "bob:test", nick: "bob", online: false, lastSeenAt: "old" },
			],
			pinnedAt: "2026-01-01T00:00:00.000Z",
			createdAt: "2026-01-01T00:00:00.000Z",
		});
		await storage.chats.mergeServerChat({
			id: "c1",
			type: "group",
			name: "g",
			ownerId: "alice:test",
			members: [],
			pinnedAt: null,
			createdAt: "2026-01-01T00:00:00.000Z",
		});
		expect((await storage.chats.getById("c1"))?.pinnedAt).toBeNull();
		await storage.chats.mergeServerChat({
			id: "c2",
			type: "group",
			name: "fresh",
			ownerId: "alice:test",
			members: [],
			unreadCount: 0,
			createdAt: "2026-01-01T00:00:00.000Z",
		});
		expect((await storage.chats.getById("c2"))?.unreadCount).toBe(0);

		await storage.chats.updateMemberStatus("bob:test", false, "new");
		expect(
			(await storage.chats.getById("c1"))?.members.find(
				(m) => m.id === "bob:test",
			)?.lastSeenAt,
		).toBeUndefined();

		await storage.messages.upsert({
			id: "m1",
			chatId: "c1",
			fromId: "alice:test",
			fromNick: "alice",
			text: "hi",
			createdAt: "2026-01-01T00:00:00.000Z",
			viewCount: 5,
			readBy: ["bob:test"],
		});
		await storage.messages.upsert({
			id: "m1",
			chatId: "c1",
			fromId: "alice:test",
			fromNick: "alice",
			text: "hi2",
			createdAt: "2026-01-01T00:00:00.000Z",
			viewCount: 2,
			readBy: [],
		});
		const row = await storage.messages.getById("c1", "m1");
		expect(row?.viewCount).toBe(5);
		expect(row?.readBy).toEqual(["bob:test"]);

		await storage.threadMessages.upsert(
			{
				id: "t1",
				chatId: "c1",
				fromId: "alice:test",
				fromNick: "alice",
				text: "a",
				createdAt: "2026-01-01T00:00:00.000Z",
				readBy: ["bob:test"],
			},
			"th1",
		);
		await storage.threadMessages.upsert(
			{
				id: "t1",
				chatId: "c1",
				fromId: "alice:test",
				fromNick: "alice",
				text: "b",
				createdAt: "2026-01-01T00:00:00.000Z",
				readBy: ["carol:test"],
			},
			"th1",
		);
		expect((await storage.threadMessages.getById("th1", "t1"))?.readBy).toEqual(
			["bob:test", "carol:test"],
		);
	});

	it("cleans pending blobs on chat removal, guards tx account and supports background session", async () => {
		const { storage } = setup();
		storage.setActiveAccountKey("alice:test");
		await storage.pendingBlobs.put({
			id: "b1",
			blob: new Blob(["x"]),
			name: "a",
			mimeType: "text/plain",
			size: 1,
		});
		await storage.outbox.enqueue({
			kind: "send",
			opId: "op1",
			chatId: "c1",
			msgId: "m1",
			text: "x",
			pendingFileClientIds: ["b1"],
			createdAt: "2026-01-01T00:00:00.000Z",
			attempts: 0,
		});
		await storage.chats.remove("c1");
		expect(await storage.pendingBlobs.get("b1")).toBeUndefined();
		expect(await storage.outbox.list()).toEqual([]);

		await expect(
			storage.runReadWriteTx(["messages"], async (tx) => {
				storage.setActiveAccountKey("bob:test");
				await tx.upsertMessage(
					{
						id: "m2",
						chatId: "c1",
						fromId: "alice:test",
						fromNick: "alice",
						text: "x",
						createdAt: "2026-01-01T00:00:00.000Z",
					},
					"queued",
				);
			}),
		).rejects.toThrow("sync account changed");

		storage.setActiveAccountKey("alice:test");
		storage.setBackgroundSession({ token: "t", accountKey: "alice:test" });
		expect(await storage.readBackgroundSession()).toEqual({
			token: "t",
			accountKey: "alice:test",
		});
		await storage.clearBackgroundSession();
		expect(await storage.readBackgroundSession()).toBeNull();

		// A transaction may only touch stores listed in its scope.
		await expect(
			storage.runReadWriteTx(["outbox"], async (tx) => {
				await tx.upsertMessage(
					{
						id: "m3",
						chatId: "c1",
						fromId: "alice:test",
						fromNick: "alice",
						text: "x",
						createdAt: "2026-01-01T00:00:00.000Z",
					},
					"queued",
				);
			}),
		).rejects.toThrow("store messages is not part of the transaction");
		expect(await storage.messages.getByIdAny("m3")).toBeUndefined();
		await storage.messages.upsert({
			id: "m4",
			chatId: "c1",
			fromId: "alice:test",
			fromNick: "alice",
			text: "x",
			createdAt: "2026-01-01T00:00:00.000Z",
			readBy: ["bob:test"],
		});
		await storage.messages.markAsRead(["m4"]);
		expect((await storage.messages.getById("c1", "m4"))?.readBy).toEqual([
			"bob:test",
		]);

		// Account switch between async iterations inside one tx is rejected.
		const pendingTx = storage.runReadWriteTx(["pendingBlobs"], async (tx) => {
			const next = Promise.resolve().then(() =>
				storage.setActiveAccountKey("bob:test"),
			);
			await next;
			await tx.putPendingBlobs([
				{
					id: "late",
					blob: new Blob(["x"]),
					name: "x",
					mimeType: "text/plain",
					size: 1,
				},
			]);
		});
		await expect(pendingTx).rejects.toThrow("sync account changed");
		storage.setActiveAccountKey("alice:test");
		expect(await storage.pendingBlobs.get("late")).toBeUndefined();
	});

	it("sorts reads, clones values and clears staged blobs of removed chat ops", async () => {
		const { storage } = setup();
		storage.setActiveAccountKey("alice:test");
		const mk = (id: string, createdAt: string): Message => ({
			id,
			chatId: "c1",
			fromId: "alice:test",
			fromNick: "alice",
			text: id,
			createdAt,
		});
		await storage.messages.upsertMany([
			mk("m2", "2026-01-01T00:00:09.9Z"),
			mk("m1", "2026-01-01T00:00:09Z"),
			mk("m3", "2026-01-01T00:00:09.973Z"),
		]);
		expect((await storage.messages.getByChat("c1")).map((m) => m.id)).toEqual([
			"m1",
			"m2",
			"m3",
		]);
		await storage.threadMessages.upsertMany(
			[mk("t2", "2026-01-01T00:00:09.9Z"), mk("t1", "2026-01-01T00:00:09Z")],
			"th1",
		);
		expect(
			(await storage.threadMessages.getByThread("th1")).map((m) => m.id),
		).toEqual(["t1", "t2"]);

		// Returned rows and meta are clones, not live store references.
		const listed = await storage.messages.getByChat("c1");
		listed[0].text = "mutated";
		expect((await storage.messages.getById("c1", "m1"))?.text).toBe("m1");
		await storage.meta.set("obj", { a: 1 });
		const value = (await storage.meta.get("obj")) as { a: number };
		value.a = 2;
		expect(await storage.meta.get("obj")).toEqual({ a: 1 });

		await storage.pendingBlobs.put({
			id: "blob-op",
			blob: new Blob(["x"]),
			name: "x",
			mimeType: "text/plain",
			size: 1,
		});
		await storage.outbox.enqueue({
			kind: "send",
			opId: "op-x",
			chatId: "c1",
			msgId: "m1",
			text: "x",
			pendingFileClientIds: ["blob-op"],
			createdAt: "2026-01-01T00:00:00.000Z",
			attempts: 0,
		});
		await storage.outbox.removeByChat("c1");
		expect(await storage.pendingBlobs.get("blob-op")).toBeUndefined();

		// Outbox list returns clones: mutating it does not change the store.
		await storage.outbox.enqueue({
			kind: "send",
			opId: "op-y",
			chatId: "c2",
			msgId: "m9",
			text: "x",
			pendingFileClientIds: [],
			createdAt: "2026-01-01T00:00:00.000Z",
			attempts: 0,
		});
		const ops = await storage.outbox.list();
		ops[0].attempts = 99;
		expect((await storage.outbox.list())[0].attempts).toBe(0);

		// Threads are cloned on write and read too.
		const thread = {
			id: "th1",
			chatId: "c1",
			parentMessageId: "m1",
			parentMessageText: "p",
			parentMessageFrom: "alice",
			createdAt: "2026-01-01T00:00:00.000Z",
			messageCount: 1,
		};
		await storage.threads.upsert(thread);
		thread.messageCount = 99;
		expect((await storage.threads.getById("th1"))?.messageCount).toBe(1);
		const readThread = await storage.threads.getById("th1");
		if (readThread !== undefined) readThread.messageCount = 50;
		expect((await storage.threads.getById("th1"))?.messageCount).toBe(1);

		// Receipt/reaction merges bump _updatedAt like the web adapter.
		const before = (await storage.messages.getById("c1", "m1"))?._updatedAt;
		await new Promise((resolve) => setTimeout(resolve, 2));
		await storage.applyReadState("m1", "dave:test");
		const afterRead = (await storage.messages.getById("c1", "m1"))?._updatedAt;
		expect(afterRead).not.toBe(before);
		await new Promise((resolve) => setTimeout(resolve, 2));
		await storage.applyReactionsState("m1", [
			{ emoji: "👍", count: 1 },
			{ emoji: "❤️", count: 2 },
		]);
		const afterReaction = (await storage.messages.getById("c1", "m1"))
			?._updatedAt;
		expect(afterReaction).not.toBe(afterRead);
		await new Promise((resolve) => setTimeout(resolve, 2));
		await storage.applyReactionsState("m1", [
			{ emoji: "❤️", count: 2 },
			{ emoji: "👍", count: 1 },
		]);
		expect((await storage.messages.getById("c1", "m1"))?._updatedAt).toBe(
			afterReaction,
		);
		await new Promise((resolve) => setTimeout(resolve, 2));
		await storage.applyReadState("m1", "dave:test");
		await storage.applyReactionsState("m1", [
			{ emoji: "👍", count: 1 },
			{ emoji: "❤️", count: 2 },
		]);
		expect((await storage.messages.getById("c1", "m1"))?._updatedAt).toBe(
			afterReaction,
		);

		// Lower viewCount is a no-op and must keep _updatedAt unchanged.
		await storage.messages.updateViewCount("m1", 10);
		const afterViews = (await storage.messages.getById("c1", "m1"))?._updatedAt;
		await new Promise((resolve) => setTimeout(resolve, 2));
		await storage.applyViewCount("m1", 5);
		const rowAfterLower = await storage.messages.getById("c1", "m1");
		expect(rowAfterLower?.viewCount).toBe(10);
		expect(rowAfterLower?._updatedAt).toBe(afterViews);

		// Staged blobs referenced by avatar intents are not swept as orphans.
		await storage.pendingBlobs.put({
			id: "avatar-blob",
			blob: new Blob(["avatar"]),
			name: "a.png",
			mimeType: "image/png",
			size: 6,
		});
		await storage.meta.setNoNotify("pendingChatIntents", [
			{
				intentId: "i1",
				kind: "avatar",
				chatId: "c1",
				blobId: "avatar-blob",
				fileName: "a.png",
				mimeType: "image/png",
				createdAt: "2026-01-01T00:00:00.000Z",
			},
		]);
		expect(await sweepUnreferencedPendingBlobs()).toEqual({ removed: 0 });
		expect(await storage.pendingBlobs.get("avatar-blob")).toBeDefined();
	});

	it("matches no-op and clone semantics for receipts, pending rows and chat updates", async () => {
		const { storage } = setup();
		storage.setActiveAccountKey("alice:test");
		await storage.chats.upsert({
			id: "c1",
			type: "group",
			name: "g",
			ownerId: "alice:test",
			members: [{ id: "bob:test", nick: "bob", displayName: "bob" }],
			unreadCount: 2,
			createdAt: "2026-01-01T00:00:00.000Z",
		});
		const beforeUnread = (await storage.chats.getById("c1"))?._updatedAt;
		await storage.chats.setUnread("c1", 2);
		expect((await storage.chats.getById("c1"))?._updatedAt).toBe(beforeUnread);
		await storage.chats.updateMemberProfile("bob:test", "bob");
		expect((await storage.chats.getById("c1"))?._updatedAt).toBe(beforeUnread);

		await storage.messages.upsert(
			{
				id: "m1",
				chatId: "c1",
				fromId: "alice:test",
				fromNick: "alice",
				text: "hi",
				createdAt: "2026-01-01T00:00:00.000Z",
			},
			"queued",
		);
		const pending = await storage.messages.getPending();
		pending[0].text = "mutated";
		expect((await storage.messages.getPending())[0].text).toBe("hi");

		const reactions = [{ emoji: "👍", count: 1 }];
		await storage.messages.updateReactions("c1", "m1", reactions);
		reactions[0].count = 99;
		expect(
			(await storage.messages.getById("c1", "m1"))?.reactions?.[0].count,
		).toBe(1);

		const beforeDelete = (await storage.messages.getById("c1", "m1"))
			?._updatedAt;
		await storage.messages.applyDelete("c1", "m1");
		expect((await storage.messages.getById("c1", "m1"))?._updatedAt).toBe(
			beforeDelete,
		);
	});
});

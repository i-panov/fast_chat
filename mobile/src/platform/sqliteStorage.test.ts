import type { Chat, Message, Thread } from "@fastchat/shared/types/api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSqliteStorage, type MobileStorage } from "./sqliteStorage.ts";
import { createNodeSqliteProvider } from "./sqliteTestBackend.ts";

let provider: ReturnType<typeof createNodeSqliteProvider>;
let storage: MobileStorage;

beforeEach(() => {
	provider = createNodeSqliteProvider();
	storage = createSqliteStorage(provider, { onChange: vi.fn() });
	storage.setActiveAccountKey("alice:test");
});

function chat(id: string, overrides: Partial<Chat> = {}): Chat {
	return {
		id,
		type: "group",
		name: "Group",
		ownerId: "alice:test",
		members: [
			{ id: "alice:test", nick: "alice", online: true },
			{ id: "bob:test", nick: "bob", online: false, lastSeenAt: "old" },
		],
		createdAt: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

function message(id: string, overrides: Partial<Message> = {}): Message {
	return {
		id,
		chatId: "c1",
		fromId: "alice:test",
		fromNick: "alice",
		text: "hello",
		createdAt: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

describe("SQLite StoragePort", () => {
	it("isolates accounts and preserves per-user chat fields on server merge", async () => {
		await storage.chats.upsert(
			chat("c1", {
				pinnedAt: "2026-01-02T00:00:00.000Z",
				unreadCount: 3,
				members: [
					{ id: "alice:test", nick: "alice" },
					{ id: "bob:test", nick: "bob", online: false, lastSeenAt: "old" },
				],
			}),
		);
		await storage.chats.mergeServerChat(
			chat("c1", { pinnedAt: null, unreadCount: 0, members: [] }),
		);
		const merged = await storage.chats.getById("c1");
		expect(merged?.pinnedAt).toBeNull();
		expect(merged?.unreadCount).toBe(3);

		await storage.chats.updateMemberStatus("bob:test", false, "new");
		expect(
			(await storage.chats.getById("c1"))?.members.find(
				(member) => member.id === "bob:test",
			)?.lastSeenAt,
		).toBeUndefined();

		storage.setActiveAccountKey("bob:test");
		expect(await storage.chats.getAll()).toEqual([]);
		await storage.chats.upsert(
			chat("c2", { ownerId: "bob:test", members: [] }),
		);
		expect((await storage.chats.getAll()).map((c) => c.id)).toEqual(["c2"]);
	});

	it("keeps failed status, read receipts and max view count on message replays", async () => {
		await storage.messages.upsert(
			message("m1", { viewCount: 5, readBy: ["bob:test"] }),
		);
		await storage.messages.upsert(
			message("m1", { text: "edited", viewCount: 2, readBy: [] }),
			"failed",
		);
		const row = await storage.messages.getById("c1", "m1");
		expect(row?.status).toBe("failed");
		expect(row?.text).toBe("edited");
		expect(row?.viewCount).toBe(5);
		expect(row?.readBy).toEqual(["bob:test"]);
		expect((await storage.messages.getPending()).map((m) => m.id)).toEqual([]);

		await storage.messages.upsert(message("m2"), "queued");
		expect((await storage.messages.getPending()).map((m) => m.id)).toEqual([
			"m2",
		]);
	});

	it("rolls back atomic writes and enforces transaction scope/account guards", async () => {
		await storage.messages.upsert(message("m1", { text: "old" }));

		await expect(
			storage.runReadWriteTx(["messages", "outbox"], async (tx) => {
				await tx.upsertMessage(message("m1", { text: "new" }), "queued");
				throw new Error("boom");
			}),
		).rejects.toThrow("boom");
		expect((await storage.messages.getById("c1", "m1"))?.text).toBe("old");

		await expect(
			storage.runReadWriteTx(["outbox"], async (tx) => {
				await tx.upsertMessage(message("m3"), "queued");
			}),
		).rejects.toThrow("store messages is not part of the transaction");
		expect(await storage.messages.getByIdAny("m3")).toBeUndefined();

		await expect(
			storage.runReadWriteTx(["messages"], async (tx) => {
				storage.setActiveAccountKey("bob:test");
				await tx.upsertMessage(message("m4"), "queued");
			}),
		).rejects.toThrow("sync account changed");

		storage.setActiveAccountKey("alice:test");
		await storage.runReadWriteTx(
			["messages", "threadMessages", "threads", "pendingBlobs", "outbox"],
			async (tx) => {
				await tx.upsertMessage(message("m5"), "queued");
				await tx.upsertThreadMessage(message("tm1"), "th1", "queued");
				await tx.bumpThreadCount("th1", 1);
				await tx.putPendingBlobs([
					{
						id: "b1",
						blob: new Blob(["bytes"], { type: "text/plain" }),
						name: "a.txt",
						mimeType: "text/plain",
						size: 5,
					},
				]);
				await tx.enqueueOutbox({
					kind: "send",
					opId: "op1",
					chatId: "c1",
					msgId: "m5",
					text: "hello",
					pendingFileClientIds: ["b1"],
					createdAt: "2026-01-01T00:00:00.000Z",
					attempts: 0,
				});
			},
		);
		expect(await storage.pendingBlobs.listIds()).toEqual(["b1"]);
		expect(await (await storage.pendingBlobs.get("b1"))?.blob.text()).toBe(
			"bytes",
		);
	});

	it("merges read/view/reaction state across message and thread stores", async () => {
		await storage.messages.upsert(message("m1"));
		await storage.threadMessages.upsert(message("m1"), "th1");
		await storage.applyReadState("m1", "bob:test");
		expect((await storage.messages.getById("c1", "m1"))?.deliveryStatus).toBe(
			"read",
		);
		expect((await storage.threadMessages.getById("th1", "m1"))?.readBy).toEqual(
			["bob:test"],
		);

		await storage.applyViewCount("m1", 5);
		await storage.applyViewCount("m1", 2);
		expect((await storage.messages.getById("c1", "m1"))?.viewCount).toBe(5);
		expect((await storage.threadMessages.getById("th1", "m1"))?.viewCount).toBe(
			5,
		);

		const reactions = [{ emoji: "👍", count: 1, me: true }];
		await storage.applyReactionsState("m1", reactions);
		expect((await storage.messages.getById("c1", "m1"))?.reactions).toEqual(
			reactions,
		);
	});

	it("cleans pending blobs and child rows when a chat is removed", async () => {
		await storage.chats.upsert(chat("c1"));
		await storage.messages.upsert(message("m1"));
		await storage.threadMessages.upsert(message("tm1"), "th1");
		await storage.threads.upsert({
			id: "th1",
			chatId: "c1",
			parentMessageId: "m1",
			parentMessageText: "hello",
			parentMessageFrom: "alice",
			createdAt: "2026-01-01T00:00:00.000Z",
			messageCount: 1,
		} satisfies Thread);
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
		expect(await storage.chats.getById("c1")).toBeUndefined();
		expect(await storage.messages.getAll()).toEqual([]);
		expect(await storage.threadMessages.getByIdAny("tm1")).toBeUndefined();
		expect(await storage.threads.getById("th1")).toBeUndefined();
		expect(await storage.outbox.list()).toEqual([]);
		expect(await storage.pendingBlobs.get("b1")).toBeUndefined();
	});

	it("isolates message ids per chat and migrates legacy primary keys", async () => {
		await storage.messages.upsert(
			message("same", { chatId: "c1", text: "one" }),
		);
		await storage.messages.upsert(
			message("same", { chatId: "c2", text: "two" }),
		);
		expect((await storage.messages.getById("c1", "same"))?.text).toBe("one");
		expect((await storage.messages.getById("c2", "same"))?.text).toBe("two");
		await storage.messages.remove("c2", "same");
		expect((await storage.messages.getById("c1", "same"))?.text).toBe("one");
		expect(await storage.messages.getById("c2", "same")).toBeUndefined();

		await storage.threadMessages.upsert(
			message("t-same", { chatId: "c1", threadId: "t1" }),
			"t1",
		);
		await storage.threadMessages.upsert(
			message("t-same", { chatId: "c2", threadId: "t2" }),
			"t2",
		);
		expect((await storage.threadMessages.getById("t1", "t-same"))?.chatId).toBe(
			"c1",
		);
		expect((await storage.threadMessages.getById("t2", "t-same"))?.chatId).toBe(
			"c2",
		);

		const legacyProvider = createNodeSqliteProvider();
		const legacyName = `fastchat_${encodeURIComponent("alice:test")}`;
		const raw = await legacyProvider.open(legacyName);
		await raw.execAsync(
			"CREATE TABLE messages (id TEXT PRIMARY KEY NOT NULL, chat_id TEXT NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL);",
		);
		const legacyOne = {
			...message("m1", { chatId: "c1", text: "legacy one" }),
			status: "sent",
			_updatedAt: "2026-01-01T00:00:00.000Z",
		};
		await raw.runAsync(
			"INSERT INTO messages (id, chat_id, updated_at, data) VALUES (?, ?, ?, ?)",
			[
				legacyOne.id,
				legacyOne.chatId,
				legacyOne._updatedAt,
				JSON.stringify(legacyOne),
			],
		);
		const legacyStorage = createSqliteStorage(legacyProvider, {
			onChange: vi.fn(),
		});
		legacyStorage.setActiveAccountKey("alice:test");
		expect(await legacyStorage.messages.getById("c1", "m1")).toMatchObject({
			text: "legacy one",
		});
		await legacyStorage.messages.upsert(
			message("m1", { chatId: "c2", text: "new chat same id" }),
		);
		expect(await legacyStorage.messages.getById("c1", "m1")).toMatchObject({
			text: "legacy one",
		});
		expect(await legacyStorage.messages.getById("c2", "m1")).toMatchObject({
			text: "new chat same id",
		});
	});

	it("persists the background session token outside SQLite", async () => {
		storage.setBackgroundSession({
			token: "secret-tok",
			accountKey: "alice:test",
		});
		// setBackgroundSession mirrors the async adapter; flush microtasks.
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(await storage.readBackgroundSession()).toEqual({
			token: "secret-tok",
			accountKey: "alice:test",
		});
		const bg = await provider.open("fastchat_background");
		const row = await bg.getFirstAsync<Record<string, unknown>>(
			"SELECT * FROM background_session WHERE slot = 'active'",
		);
		expect(row).toEqual({ slot: "active", account_key: "alice:test" });
		expect(JSON.stringify(row)).not.toContain("secret-tok");
		await storage.clearBackgroundSession();
		expect(await storage.readBackgroundSession()).toBeNull();
	});

	it("drops the legacy plaintext background token during migration", async () => {
		const legacyProvider = createNodeSqliteProvider();
		const bg = await legacyProvider.open("fastchat_background");
		await bg.execAsync(
			"CREATE TABLE background_session (slot TEXT PRIMARY KEY NOT NULL, token TEXT NOT NULL, account_key TEXT NOT NULL);",
		);
		await bg.runAsync(
			"INSERT INTO background_session (slot, token, account_key) VALUES ('active', 'legacy-token', 'alice:test')",
		);
		const legacyStorage = createSqliteStorage(legacyProvider, {
			onChange: vi.fn(),
		});
		expect(await legacyStorage.readBackgroundSession()).toBeNull();
		legacyStorage.setBackgroundSession({
			token: "fresh-token",
			accountKey: "alice:test",
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		const row = await bg.getFirstAsync<Record<string, unknown>>(
			"SELECT * FROM background_session WHERE slot = 'active'",
		);
		expect(row).toEqual({ slot: "active", account_key: "alice:test" });
		expect(JSON.stringify(row)).not.toContain("legacy-token");
		expect(JSON.stringify(row)).not.toContain("fresh-token");
	});
});

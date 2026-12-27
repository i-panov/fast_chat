import { openDB } from "idb";
import { beforeEach, describe, expect, it } from "vitest";
import { setActiveAccountKey } from "./init.ts";
import { messagesRepo } from "./messagesRepo.ts";
import { threadMessagesRepo } from "./threadMessagesRepo.ts";

const ACCOUNT = "migrate:test";
const DB_NAME = `fast_chat_${ACCOUNT}`;

async function createLegacyV4Database(): Promise<void> {
	const db = await openDB(DB_NAME, 4, {
		upgrade(database) {
			const chats = database.createObjectStore("chats", { keyPath: "id" });
			chats.createIndex("_updatedAt", "_updatedAt");

			const messages = database.createObjectStore("messages", {
				keyPath: "id",
			});
			messages.createIndex("chatId", "chatId");
			messages.createIndex("_updatedAt", "_updatedAt");
			messages.createIndex("status", "status");

			database.createObjectStore("outbox", { keyPath: "opId" });
			database.createObjectStore("pendingBlobs", { keyPath: "id" });
			database.createObjectStore("meta", { keyPath: "key" });

			const threads = database.createObjectStore("threads", {
				keyPath: "id",
			});
			threads.createIndex("chatId", "chatId");
			threads.createIndex("_updatedAt", "_updatedAt");

			const tm = database.createObjectStore("threadMessages", {
				keyPath: "id",
			});
			tm.createIndex("threadId", "threadId");
			tm.createIndex("chatId", "chatId");
			tm.createIndex("_updatedAt", "_updatedAt");

			const fileCache = database.createObjectStore("fileCache", {
				keyPath: "url",
			});
			fileCache.createIndex("cachedAt", "cachedAt");

			const decrypted = database.createObjectStore("decryptedFiles", {
				keyPath: "key",
			});
			decrypted.createIndex("cachedAt", "cachedAt");
		},
	});
	const base = {
		fromId: "alice:test",
		fromNick: "alice",
		text: "legacy",
		createdAt: "2026-01-01T00:00:00Z",
		status: "sent",
		_updatedAt: "2026-01-01T00:00:00Z",
	};
	await db.put("messages", {
		...base,
		id: "m1",
		chatId: "chat-1",
	});
	await db.put("threadMessages", {
		...base,
		id: "tm1",
		threadId: "th1",
		chatId: "chat-1",
	});
	db.close();
}

beforeEach(() => {
	setActiveAccountKey(ACCOUNT);
});

describe("IndexedDB v4 to v5 migration", () => {
	it("re-keys messages and thread messages by their composite identity", async () => {
		await createLegacyV4Database();

		expect((await messagesRepo.getById("chat-1", "m1"))?.text).toBe("legacy");
		expect((await threadMessagesRepo.getById("th1", "tm1"))?.text).toBe(
			"legacy",
		);

		// The same message id can now live in another chat without overwriting
		// the migrated row.
		await messagesRepo.upsert({
			id: "m1",
			chatId: "chat-2",
			fromId: "bob:test",
			fromNick: "bob",
			text: "other",
			createdAt: "2026-01-01T00:00:01Z",
		});
		expect((await messagesRepo.getById("chat-1", "m1"))?.text).toBe("legacy");
		expect((await messagesRepo.getById("chat-2", "m1"))?.text).toBe("other");
	});
});

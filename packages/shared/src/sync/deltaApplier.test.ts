import { beforeEach, describe, expect, it } from "vitest";
import { configureShared, resetShared } from "../runtime.ts";
import { createInMemoryStorage } from "../testing/inMemoryStorage.ts";
import type { SyncResponse } from "../types/api.ts";
import { applyDelta } from "./deltaApplier.ts";

let storage = createInMemoryStorage();

beforeEach(async () => {
	resetShared();
	storage = createInMemoryStorage();
	configureShared({ storage });
	storage.setActiveAccountKey("alice:test");
	await storage.meta.setNoNotify("tombstones.v1", []);
});

function delta(overrides: Partial<SyncResponse> = {}): SyncResponse {
	return {
		serverNow: "2026-01-01T01:00:00.000Z",
		chats: [],
		deletedChats: [],
		messages: [],
		deletedMessages: [],
		...overrides,
	};
}

describe("applyDelta in shared core", () => {
	it("stores chats and messages and records reads", async () => {
		await applyDelta(
			delta({
				chats: [
					{
						id: "c1",
						type: "group",
						name: "g",
						ownerId: "alice:test",
						members: [
							{ id: "alice:test", nick: "alice" },
							{ id: "bob:test", nick: "bob" },
						],
						createdAt: "2026-01-01T00:00:00.000Z",
					},
				],
				messages: [
					{
						id: "m1",
						chatId: "c1",
						fromId: "bob:test",
						fromNick: "bob",
						text: "hi",
						createdAt: "2026-01-01T00:00:00.000Z",
					},
				],
				readUpdates: [
					{
						messageId: "m1",
						chatId: "c1",
						userId: "carol:test",
						status: "read",
						readAt: "2026-01-01T00:05:00.000Z",
					},
				],
			}),
		);

		expect((await storage.chats.getById("c1"))?.name).toBe("g");
		const message = await storage.messages.getById("c1", "m1");
		expect(message?.text).toBe("hi");
		expect(message?.readBy).toEqual(["carol:test"]);
	});

	it("drops queued edits beaten by a newer server edit and removes deleted chats", async () => {
		await storage.chats.upsert({
			id: "c1",
			type: "group",
			name: "g",
			ownerId: "alice:test",
			members: [],
			createdAt: "2026-01-01T00:00:00.000Z",
		});
		await storage.chats.upsert({
			id: "c2",
			type: "group",
			name: "gone",
			ownerId: "alice:test",
			members: [],
			createdAt: "2026-01-01T00:00:00.000Z",
		});
		await storage.outbox.enqueue({
			kind: "edit",
			opId: "edit-1",
			chatId: "c1",
			messageId: "m1",
			text: "local",
			pendingFileClientIds: [],
			keptFileIds: [],
			filesToRemove: [],
			clientEditedAt: "2026-01-01T00:30:00.000Z",
			createdAt: "2026-01-01T00:00:00.000Z",
			attempts: 0,
		});

		await applyDelta(
			delta({
				deletedChats: [{ chatId: "c2", deletedAt: "2026-01-01T00:00:00.000Z" }],
				messages: [
					{
						id: "m1",
						chatId: "c1",
						fromId: "alice:test",
						fromNick: "alice",
						text: "server newer",
						createdAt: "2026-01-01T00:00:00.000Z",
						editedAt: "2026-01-01T00:40:00.000Z",
					},
				],
			}),
		);

		expect(await storage.outbox.list()).toEqual([]);
		expect((await storage.messages.getById("c1", "m1"))?.text).toBe(
			"server newer",
		);
		expect(await storage.chats.getById("c2")).toBeUndefined();
	});
});

import { beforeEach, describe, expect, it } from "vitest";
import type { Chat } from "../types/api.ts";
import { chatsRepo } from "./chatsRepo.ts";
import { setActiveAccountKey } from "./init.ts";
import { subscribeToChanges } from "./notify.ts";
import { outboxRepo } from "./outboxRepo.ts";

function chat(id: string, type: Chat["type"], createdAt: string): Chat {
	return {
		id,
		type,
		name: id,
		ownerId: "alice:test",
		members: [{ id: "alice:test", nick: "alice" }],
		createdAt,
	};
}

function lastMessage(createdAt: string): Chat["lastMessage"] {
	return {
		id: `m-${createdAt}`,
		fromId: "bob:test",
		createdAt,
		encrypted: false,
		kind: "text",
		text: "hi",
	};
}

beforeEach(() => {
	setActiveAccountKey("alice:test");
});

describe("chatsRepo", () => {
	it("sorts pinned chats first, then by the last activity", async () => {
		await chatsRepo.upsertMany([
			{
				...chat("g2", "group", "2026-01-03T00:00:00Z"),
				lastMessage: lastMessage("2026-01-05T00:00:00Z"),
			},
			{
				...chat("g1", "group", "2026-01-02T00:00:00Z"),
				lastMessage: lastMessage("2026-01-10T00:00:00Z"),
			},
			{
				...chat("self", "self", "2026-01-01T00:00:00Z"),
				lastMessage: lastMessage("2026-01-12T00:00:00Z"),
			},
			{
				...chat("old", "group", "2026-01-01T00:00:00Z"),
				lastMessage: lastMessage("2026-01-02T00:00:00Z"),
				pinnedAt: "2026-02-01T00:00:00Z",
			},
		]);

		expect((await chatsRepo.getAll()).map((c) => c.id)).toEqual([
			"old",
			"self",
			"g1",
			"g2",
		]);
		expect((await chatsRepo.getById("g1"))?.name).toBe("g1");
		expect(await chatsRepo.getById("missing")).toBeUndefined();
	});

	it("stores the preview, the unread count and the pin", async () => {
		const message = lastMessage("2026-01-05T00:00:00Z");
		await chatsRepo.upsert({
			...chat("g1", "group", "2026-01-02T00:00:00Z"),
			lastMessage: message,
			unreadCount: 3,
			pinnedAt: "2026-01-06T00:00:00Z",
		});

		const stored = await chatsRepo.getById("g1");
		expect(stored?.lastMessage).toEqual(message);
		expect(stored?.unreadCount).toBe(3);
		expect(stored?.pinnedAt).toBe("2026-01-06T00:00:00Z");

		await chatsRepo.setPinnedAt("g1", null);
		expect((await chatsRepo.getById("g1"))?.pinnedAt).toBeNull();
		expect((await chatsRepo.getById("g1"))?.lastMessage).toEqual(message);
	});

	it("keeps the per-user fields of a broadcast chat view", async () => {
		await chatsRepo.upsert({
			...chat("g1", "group", "2026-01-02T00:00:00Z"),
			lastMessage: lastMessage("2026-01-05T00:00:00Z"),
			unreadCount: 3,
			pinnedAt: "2026-01-06T00:00:00Z",
		});

		// An SSE chat event has no viewer: unreadCount is 0 and pinnedAt is
		// absent, so the broadcast view must not clear them. The preview is
		// not per-user and follows the server.
		const newer = lastMessage("2026-01-07T00:00:00Z");
		await chatsRepo.mergeServerChat({
			...chat("g1", "group", "2026-01-02T00:00:00Z"),
			name: "renamed",
			lastMessage: newer,
			unreadCount: 0,
		});

		const stored = await chatsRepo.getById("g1");
		expect(stored?.name).toBe("renamed");
		expect(stored?.lastMessage).toEqual(newer);
		expect(stored?.unreadCount).toBe(3);
		expect(stored?.pinnedAt).toBe("2026-01-06T00:00:00Z");
	});

	it("stores a new chat from a broadcast view as is", async () => {
		await chatsRepo.mergeServerChat({
			...chat("g2", "group", "2026-01-02T00:00:00Z"),
			unreadCount: 0,
		});

		expect((await chatsRepo.getById("g2"))?.name).toBe("g2");
	});

	it("clears the unread badge without touching the preview or the pin", async () => {
		const message = lastMessage("2026-01-05T00:00:00Z");
		await chatsRepo.upsert({
			...chat("g1", "group", "2026-01-02T00:00:00Z"),
			lastMessage: message,
			unreadCount: 3,
			pinnedAt: "2026-01-06T00:00:00Z",
		});

		await chatsRepo.setUnread("g1", 0);
		expect((await chatsRepo.getById("g1"))?.unreadCount).toBe(0);

		const stored = await chatsRepo.getById("g1");
		expect(stored?.lastMessage).toEqual(message);
		expect(stored?.pinnedAt).toBe("2026-01-06T00:00:00Z");

		// A missing row is a no-op, not a new chat.
		await chatsRepo.setUnread("missing", 0);
		expect(await chatsRepo.getById("missing")).toBeUndefined();
	});

	it("ignores empty batches", async () => {
		await chatsRepo.upsertMany([]);
		await chatsRepo.removeMany([]);

		expect(await chatsRepo.getAll()).toEqual([]);
	});

	it("removes one or many chats", async () => {
		await chatsRepo.upsertMany([
			chat("g1", "group", "2026-01-02T00:00:00Z"),
			chat("g2", "group", "2026-01-03T00:00:00Z"),
		]);

		await chatsRepo.remove("g1");
		expect((await chatsRepo.getAll()).map((c) => c.id)).toEqual(["g2"]);

		await chatsRepo.removeMany(["g2"]);
		expect(await chatsRepo.getAll()).toEqual([]);
	});

	it("tracks member presence", async () => {
		await chatsRepo.upsert({
			...chat("g1", "group", "2026-01-02T00:00:00Z"),
			members: [
				{ id: "alice:test", nick: "alice" },
				{ id: "bob:test", nick: "bob", online: false },
			],
		});

		await chatsRepo.updateMemberStatus("bob:test", true);
		expect(
			(await chatsRepo.getById("g1"))?.members.find((m) => m.id === "bob:test")
				?.online,
		).toBe(true);

		await chatsRepo.updateMemberStatus("ghost:test", true);
		expect((await chatsRepo.getById("g1"))?.members).toHaveLength(2);
	});

	it("keeps the last-seen trail on direct chats only", async () => {
		await chatsRepo.upsertMany([
			{
				...chat("g1", "group", "2026-01-02T00:00:00Z"),
				members: [
					{ id: "alice:test", nick: "alice" },
					{ id: "bob:test", nick: "bob", online: true },
				],
			},
			{
				...chat("p1", "private", "2026-01-03T00:00:00Z"),
				members: [
					{ id: "alice:test", nick: "alice" },
					{ id: "bob:test", nick: "bob", online: true },
				],
			},
		]);
		const seen = "2026-12-02T10:00:00Z";

		await chatsRepo.updateMemberStatus("bob:test", false, seen);
		let bob = (await chatsRepo.getById("p1"))?.members.find(
			(m) => m.id === "bob:test",
		);
		expect(bob?.online).toBe(false);
		expect(bob?.lastSeenAt).toBe(seen);
		expect(
			(await chatsRepo.getById("g1"))?.members.find((m) => m.id === "bob:test")
				?.lastSeenAt,
		).toBeUndefined();

		// A later offline event without an instant keeps the stored one.
		await chatsRepo.updateMemberStatus("bob:test", false);
		bob = (await chatsRepo.getById("p1"))?.members.find(
			(m) => m.id === "bob:test",
		);
		expect(bob?.lastSeenAt).toBe(seen);

		await chatsRepo.updateMemberStatus("bob:test", true);
		bob = (await chatsRepo.getById("p1"))?.members.find(
			(m) => m.id === "bob:test",
		);
		expect(bob?.online).toBe(true);
		expect(bob?.lastSeenAt).toBeUndefined();
	});

	it("does not wake the live queries when presence did not change", async () => {
		await chatsRepo.upsert({
			...chat("p1", "private", "2026-01-03T00:00:00Z"),
			members: [
				{ id: "alice:test", nick: "alice" },
				{ id: "bob:test", nick: "bob", online: true },
			],
		});

		let changes = 0;
		const unsubscribe = subscribeToChanges(() => {
			changes += 1;
		});
		try {
			await chatsRepo.updateMemberStatus("bob:test", true);
			expect(changes).toBe(0);
		} finally {
			unsubscribe();
		}
	});

	it("updates member display names in every chat", async () => {
		const bob = { id: "bob:test", nick: "bob", displayName: "Bob" };
		await chatsRepo.upsertMany([
			{
				...chat("g1", "group", "2026-01-02T00:00:00Z"),
				members: [{ id: "alice:test", nick: "alice" }, bob],
			},
			{
				...chat("g2", "group", "2026-01-03T00:00:00Z"),
				members: [{ id: "alice:test", nick: "alice" }, bob],
			},
		]);

		await chatsRepo.updateMemberProfile("bob:test", "Bobby");

		for (const id of ["g1", "g2"]) {
			const member = (await chatsRepo.getById(id))?.members.find(
				(m) => m.id === "bob:test",
			);
			expect(member?.nick).toBe("Bobby");
			expect(member?.displayName).toBe("Bobby");
		}

		await chatsRepo.updateMemberProfile("ghost:test", "Ghost");
		expect((await chatsRepo.getById("g1"))?.members).toHaveLength(2);
	});

	it("does not wake the UI when the name is unchanged", async () => {
		const bob = { id: "bob:test", nick: "Bob", displayName: "Bob" };
		await chatsRepo.upsert({
			...chat("g1", "group", "2026-01-02T00:00:00Z"),
			members: [{ id: "alice:test", nick: "alice" }, bob],
		});
		let changes = 0;
		const unsubscribe = subscribeToChanges(() => {
			changes += 1;
		});

		// A retried or duplicated rename event must not rewrite the chat.
		await chatsRepo.updateMemberProfile("bob:test", "Bob");
		expect(changes).toBe(0);

		// One notification for the whole fan-out, no matter how many chats
		// carry the member.
		await chatsRepo.updateMemberProfile("bob:test", "Bobby");
		expect(changes).toBe(1);
		unsubscribe();
	});
});

describe("outboxRepo count", () => {
	it("counts queued ops", async () => {
		expect(await outboxRepo.count()).toBe(0);

		await outboxRepo.enqueue({
			kind: "send",
			opId: "op1",
			chatId: "c1",
			msgId: "m1",
			text: "hi",
			encrypted: false,
			pendingFileClientIds: [],
			fileHashes: [],
			createdAt: "2026-01-01T00:00:00Z",
			attempts: 0,
		});

		expect(await outboxRepo.count()).toBe(1);
	});
});

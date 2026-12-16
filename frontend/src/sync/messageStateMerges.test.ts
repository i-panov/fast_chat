import { describe, expect, it } from "vitest";
import { setActiveAccountKey } from "../db/init.ts";
import { messagesRepo } from "../db/messagesRepo.ts";
import { threadMessagesRepo } from "../db/threadMessagesRepo.ts";
import type { Message } from "../types/api.ts";
import {
	appendReader,
	applyReactionsState,
	applyReadState,
} from "./messageStateMerges.ts";

function msg(id: string): Message {
	return {
		id,
		chatId: "chat-1",
		fromId: "bob:test",
		fromNick: "bob",
		text: `text ${id}`,
		createdAt: "2026-08-30T09:00:00.000Z",
	};
}

describe("appendReader", () => {
	it("appends a new reader and ignores duplicates", () => {
		expect(appendReader(undefined, "bob:test")).toEqual(["bob:test"]);
		expect(appendReader(["bob:test"], "bob:test")).toEqual(["bob:test"]);
		expect(appendReader(["bob:test"], "carol:test")).toEqual([
			"bob:test",
			"carol:test",
		]);
	});
});

describe("applyReadState", () => {
	it("promotes to read and accumulates readers without duplicates", async () => {
		setActiveAccountKey("alice:test");
		await messagesRepo.upsertMany([msg("m1")]);

		await applyReadState("m1", "bob:test");
		await applyReadState("m1", "bob:test");
		await applyReadState("m1", "carol:test");

		const stored = await messagesRepo.getById("chat-1", "m1");
		expect(stored?.readBy).toEqual(["bob:test", "carol:test"]);
		expect(stored?.deliveryStatus).toBe("read");
		const updatedAt = stored?._updatedAt;
		await new Promise((resolve) => setTimeout(resolve, 2));
		await applyReadState("m1", "bob:test");
		expect((await messagesRepo.getById("chat-1", "m1"))?._updatedAt).toBe(
			updatedAt,
		);
	});

	it("ignores unknown message ids", async () => {
		setActiveAccountKey("alice:test");
		await applyReadState("missing", "bob:test");
	});
});

describe("applyReactionsState", () => {
	it("replaces the aggregate and skips deleted rows", async () => {
		setActiveAccountKey("alice:test");
		await messagesRepo.upsertMany([
			{ ...msg("m1"), reactions: [{ emoji: "👍", count: 1 }] },
			msg("m2"),
		]);
		await messagesRepo.applyDelete("chat-1", "m2");

		await applyReactionsState("m1", [{ emoji: "❤️", count: 2 }]);
		await applyReactionsState("m2", [{ emoji: "❤️", count: 2 }]);
		await applyReactionsState("missing", [{ emoji: "❤️", count: 2 }]);

		expect((await messagesRepo.getById("chat-1", "m1"))?.reactions).toEqual([
			{ emoji: "❤️", count: 2 },
		]);
		const reactionsUpdatedAt = (await messagesRepo.getById("chat-1", "m1"))
			?._updatedAt;
		await new Promise((resolve) => setTimeout(resolve, 2));
		await applyReactionsState("m1", [{ emoji: "❤️", count: 2 }]);
		expect((await messagesRepo.getById("chat-1", "m1"))?._updatedAt).toBe(
			reactionsUpdatedAt,
		);
		expect(
			(await messagesRepo.getById("chat-1", "m2"))?.reactions,
		).toBeUndefined();
	});
});

describe("applyReactionsState on thread rows", () => {
	it("replaces the aggregate on a live thread row and skips a deleted one", async () => {
		setActiveAccountKey("alice:test");
		await threadMessagesRepo.upsert(
			{ ...msg("tm1"), reactions: [{ emoji: "👍", count: 1 }] },
			"thread-1",
		);
		await threadMessagesRepo.upsert({ ...msg("tm2") }, "thread-1");
		await threadMessagesRepo.applyDelete("thread-1", "tm2");

		await applyReactionsState("tm1", [{ emoji: "❤️", count: 2 }]);
		await applyReactionsState("tm2", [{ emoji: "❤️", count: 2 }]);

		expect(
			(await threadMessagesRepo.getById("thread-1", "tm1"))?.reactions,
		).toEqual([{ emoji: "❤️", count: 2 }]);
		expect(
			(await threadMessagesRepo.getById("thread-1", "tm2"))?.reactions,
		).toBeUndefined();
	});
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { chatsRepo } from "../../db/chatsRepo.ts";
import { setActiveAccountKey } from "../../db/init.ts";
import { outboxRepo } from "../../db/outboxRepo.ts";
import { threadsRepo } from "../../db/threadsRepo.ts";
import type { Chat } from "../../types/api.ts";
import { applyDelta } from "../deltaApplier.ts";
import { processOutbox } from "./outboxProcessor.ts";
import { resetLocalTombstones } from "./tombstones.ts";

vi.mock("@fastchat/shared/api", () => ({
	getSync: vi.fn(),
	pinChat: vi.fn(),
	unpinChat: vi.fn(),
	updateChat: vi.fn(),
	addChatMember: vi.fn(),
	removeChatMember: vi.fn(),
	deleteChat: vi.fn(),
	createThread: vi.fn(),
	getThreads: vi.fn(),
}));

import {
	addChatMember,
	createThread,
	deleteChat,
	getThreads,
	pinChat,
	removeChatMember,
	unpinChat,
	updateChat,
} from "@fastchat/shared/api";
import type { Mock } from "vitest";

const pinChatMock = pinChat as Mock;
const unpinChatMock = unpinChat as Mock;
const updateChatMock = updateChat as Mock;
const addChatMemberMock = addChatMember as Mock;
const removeChatMemberMock = removeChatMember as Mock;
const deleteChatMock = deleteChat as Mock;
const createThreadMock = createThread as Mock;
const getThreadsMock = getThreads as Mock;

function seedChat(overrides: Partial<Chat> = {}): Chat {
	return {
		id: "chat-1",
		type: "group",
		name: "old name",
		ownerId: "alice:test",
		members: [{ id: "alice:test", nick: "alice" }],
		createdAt: "2026-08-30T09:00:00.000Z",
		...overrides,
	};
}

function opIdList(): Promise<string[]> {
	return outboxRepo.list().then((ops) => ops.map((o) => o.opId));
}

beforeEach(() => {
	setActiveAccountKey("alice:test");
	resetLocalTombstones();
	vi.clearAllMocks();
	pinChatMock.mockResolvedValue({ status: "pinned" });
	unpinChatMock.mockResolvedValue({ status: "unpinned" });
	updateChatMock.mockResolvedValue({ chat: seedChat({ name: "new" }) });
	addChatMemberMock.mockResolvedValue({ chat: seedChat() });
	removeChatMemberMock.mockResolvedValue({ chat: seedChat() });
	deleteChatMock.mockResolvedValue({ status: "ok" });
	createThreadMock.mockResolvedValue({
		thread: {
			id: "m1",
			chatId: "chat-1",
			parentMessageId: "m1",
			parentMessageText: "hi",
			parentMessageFrom: "alice",
			createdAt: "2026-08-30T09:00:00.000Z",
			messageCount: 0,
		},
	});
	getThreadsMock.mockResolvedValue({ threads: [] });
});

describe("offline chat management", () => {
	it("drains a queued chat pin through the pin API", async () => {
		await chatsRepo.upsert(seedChat());
		await outboxRepo.enqueue({
			kind: "chatPin",
			opId: "pin-op",
			chatId: "chat-1",
			pinned: true,
			previousPinnedAt: null,
			createdAt: "2026-08-30T09:00:00.000Z",
			attempts: 0,
		});

		await processOutbox("tok");

		expect(pinChatMock).toHaveBeenCalledWith("tok", "chat-1");
		expect(await opIdList()).toEqual([]);
	});

	it("reverts the optimistic pin when the server reports the pin limit", async () => {
		await chatsRepo.upsert(seedChat({ pinnedAt: "2026-08-30T10:00:00.000Z" }));
		pinChatMock.mockRejectedValue(new Error("http 400: too many pinned chats"));
		await outboxRepo.enqueue({
			kind: "chatPin",
			opId: "pin-op",
			chatId: "chat-1",
			pinned: true,
			previousPinnedAt: null,
			createdAt: "2026-08-30T09:00:00.000Z",
			attempts: 0,
		});

		await processOutbox("tok");

		expect(await opIdList()).toEqual([]);
		expect((await chatsRepo.getById("chat-1"))?.pinnedAt).toBeNull();
	});

	it("drains a queued rename and drops it when the chat is gone", async () => {
		await chatsRepo.upsert(seedChat());
		await outboxRepo.enqueue({
			kind: "chatRename",
			opId: "rename-op",
			chatId: "chat-1",
			name: "new name",
			previousName: "old name",
			createdAt: "2026-08-30T09:00:00.000Z",
			attempts: 0,
		});

		await processOutbox("tok");

		expect(updateChatMock).toHaveBeenCalledWith("tok", "chat-1", {
			name: "new name",
		});
		expect(await opIdList()).toEqual([]);
	});

	it("drops a queued rename without replaying when the chat was deleted", async () => {
		await chatsRepo.upsert(seedChat());
		// The tombstone wins: the chat is deleted before the drain, so the
		// rename must not resurrect it or touch the server. The op is seeded
		// *after* the row is gone — seeding before would let removeMany's
		// cascade delete the op, and the guard under test would never run.
		await chatsRepo.remove("chat-1");
		await outboxRepo.enqueue({
			kind: "chatRename",
			opId: "rename-op",
			chatId: "chat-1",
			name: "new name",
			previousName: "old name",
			createdAt: "2026-08-30T09:00:00.000Z",
			attempts: 0,
		});

		await processOutbox("tok");

		expect(updateChatMock).not.toHaveBeenCalled();
		expect(await opIdList()).toEqual([]);
		expect(await chatsRepo.getById("chat-1")).toBeUndefined();
	});

	it("a delete tombstone purges the queued rename and the chat stays deleted", async () => {
		await chatsRepo.upsert(seedChat());

		await applyDelta({
			chats: [],
			deletedChats: [{ chatId: "chat-1", deletedAt: "2026-08-30T10:00:00Z" }],
			messages: [],
			deletedMessages: [],
			serverNow: "2026-08-30T10:00:00.000Z",
		});

		// Seeded after the tombstone applied: the row (and any op queued
		// with it) is gone, so only the chatGoneLocally guard can drop this.
		await outboxRepo.enqueue({
			kind: "chatRename",
			opId: "rename-op",
			chatId: "chat-1",
			name: "new name",
			previousName: "old name",
			createdAt: "2026-08-30T10:00:00.000Z",
			attempts: 0,
		});

		await processOutbox("tok");

		expect(updateChatMock).not.toHaveBeenCalled();
		expect(await opIdList()).toEqual([]);
		expect(await chatsRepo.getById("chat-1")).toBeUndefined();
	});

	it("keeps the optimistic rename across a stale delta snapshot", async () => {
		await chatsRepo.upsert(seedChat({ name: "optimistic" }));
		await outboxRepo.enqueue({
			kind: "chatRename",
			opId: "rename-op",
			chatId: "chat-1",
			name: "optimistic",
			previousName: "old name",
			createdAt: "2026-08-30T09:00:00.000Z",
			attempts: 0,
		});

		await applyDelta({
			chats: [seedChat({ name: "old name" })],
			deletedChats: [],
			messages: [],
			deletedMessages: [],
			serverNow: "2026-08-30T10:00:00.000Z",
		});

		expect((await chatsRepo.getById("chat-1"))?.name).toBe("optimistic");
	});

	it("drains member add/remove, treating 404 as success", async () => {
		await chatsRepo.upsert(seedChat());
		removeChatMemberMock.mockRejectedValueOnce(
			new Error("http 404: member not found"),
		);
		await outboxRepo.enqueue({
			kind: "chatMemberAdd",
			opId: "add-op",
			chatId: "chat-1",
			userId: "bob:test",
			createdAt: "2026-08-30T09:00:00.000Z",
			attempts: 0,
		});
		await outboxRepo.enqueue({
			kind: "chatMemberRemove",
			opId: "remove-op",
			chatId: "chat-1",
			userId: "carol:test",
			createdAt: "2026-08-30T09:01:00.000Z",
			attempts: 0,
		});

		await processOutbox("tok");

		expect(addChatMemberMock).toHaveBeenCalledWith("tok", "chat-1", "bob:test");
		expect(removeChatMemberMock).toHaveBeenCalledWith(
			"tok",
			"chat-1",
			"carol:test",
		);
		expect(await opIdList()).toEqual([]);
	});

	it("drops a terminally refused member removal without retrying", async () => {
		await chatsRepo.upsert(seedChat());
		removeChatMemberMock.mockRejectedValue(
			new Error("http 400: owner cannot leave the group"),
		);
		await outboxRepo.enqueue({
			kind: "chatMemberRemove",
			opId: "remove-op",
			chatId: "chat-1",
			userId: "alice:test",
			createdAt: "2026-08-30T09:00:00.000Z",
			attempts: 0,
		});

		const result = await processOutbox("tok");

		expect(result.completed).toBe(true);
		expect(await opIdList()).toEqual([]);
	});

	it("a queued delete supersedes earlier queued renames", async () => {
		await chatsRepo.upsert(seedChat());
		await outboxRepo.enqueue({
			kind: "chatRename",
			opId: "rename-op",
			chatId: "chat-1",
			name: "new name",
			previousName: "old name",
			createdAt: "2026-08-30T09:00:00.000Z",
			attempts: 0,
		});
		await outboxRepo.enqueue({
			kind: "chatDelete",
			opId: "delete-op",
			chatId: "chat-1",
			createdAt: "2026-08-30T09:01:00.000Z",
			attempts: 0,
		});

		await processOutbox("tok");

		expect(updateChatMock).not.toHaveBeenCalled();
		expect(deleteChatMock).toHaveBeenCalledWith("tok", "chat-1");
		expect(await opIdList()).toEqual([]);
		expect(await chatsRepo.getById("chat-1")).toBeUndefined();
	});

	it("treats deleteChat 404 as success and converges the row", async () => {
		await chatsRepo.upsert(seedChat());
		deleteChatMock.mockRejectedValue(new Error("http 404: chat not found"));
		await outboxRepo.enqueue({
			kind: "chatDelete",
			opId: "delete-op",
			chatId: "chat-1",
			createdAt: "2026-08-30T09:00:00.000Z",
			attempts: 0,
		});

		await processOutbox("tok");

		expect(await opIdList()).toEqual([]);
		expect(await chatsRepo.getById("chat-1")).toBeUndefined();
	});
});

describe("offline thread creation", () => {
	it("drains a queued threadCreate and keeps the natural-key row", async () => {
		await chatsRepo.upsert(seedChat());
		await threadsRepo.upsert({
			id: "m1",
			chatId: "chat-1",
			parentMessageId: "m1",
			parentMessageText: "hi",
			parentMessageFrom: "alice",
			createdAt: "2026-08-30T09:00:00.000Z",
			messageCount: 0,
		});
		await outboxRepo.enqueue({
			kind: "threadCreate",
			opId: "thread-op",
			chatId: "chat-1",
			parentMessageId: "m1",
			createdAt: "2026-08-30T09:00:00.000Z",
			attempts: 0,
		});

		await processOutbox("tok");

		expect(createThreadMock).toHaveBeenCalledWith("tok", "chat-1", "m1");
		expect(await opIdList()).toEqual([]);
		expect((await threadsRepo.getById("m1"))?.parentMessageId).toBe("m1");
	});

	it("adopts the server thread on 409 instead of failing", async () => {
		await chatsRepo.upsert(seedChat());
		await threadsRepo.upsert({
			id: "m1",
			chatId: "chat-1",
			parentMessageId: "m1",
			parentMessageText: "",
			parentMessageFrom: "",
			createdAt: "2026-08-30T09:00:00.000Z",
			messageCount: 0,
		});
		createThreadMock.mockRejectedValue(
			new Error("http 409: thread already exists"),
		);
		getThreadsMock.mockResolvedValue({
			threads: [
				{
					id: "m1",
					chatId: "chat-1",
					parentMessageId: "m1",
					parentMessageText: "hi",
					parentMessageFrom: "alice",
					createdAt: "2026-08-30T09:00:00.000Z",
					messageCount: 2,
				},
			],
		});
		await outboxRepo.enqueue({
			kind: "threadCreate",
			opId: "thread-op",
			chatId: "chat-1",
			parentMessageId: "m1",
			createdAt: "2026-08-30T09:00:00.000Z",
			attempts: 0,
		});

		await processOutbox("tok");

		expect(await opIdList()).toEqual([]);
		expect((await threadsRepo.getById("m1"))?.messageCount).toBe(2);
	});

	it("drops the optimistic thread when the parent message is gone", async () => {
		await chatsRepo.upsert(seedChat());
		await threadsRepo.upsert({
			id: "m1",
			chatId: "chat-1",
			parentMessageId: "m1",
			parentMessageText: "",
			parentMessageFrom: "",
			createdAt: "2026-08-30T09:00:00.000Z",
			messageCount: 0,
		});
		createThreadMock.mockRejectedValue(
			new Error("http 404: message not found"),
		);
		await outboxRepo.enqueue({
			kind: "threadCreate",
			opId: "thread-op",
			chatId: "chat-1",
			parentMessageId: "m1",
			createdAt: "2026-08-30T09:00:00.000Z",
			attempts: 0,
		});

		await processOutbox("tok");

		expect(await opIdList()).toEqual([]);
		expect(await threadsRepo.getById("m1")).toBeUndefined();
	});
});

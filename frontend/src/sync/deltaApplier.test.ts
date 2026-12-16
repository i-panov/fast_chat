/* eslint-disable max-lines -- the delta contract (messages, threads, tombstones, reactions, reads) is one suite; splitting it would scatter the conflict-resolution coverage. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chatsRepo } from "../db/chatsRepo.ts";
import { setActiveAccountKey } from "../db/init.ts";
import { messagesRepo } from "../db/messagesRepo.ts";
import { metaRepo } from "../db/metaRepo.ts";
import { outboxRepo } from "../db/outboxRepo.ts";
import { pendingBlobsRepo } from "../db/pendingBlobsRepo.ts";
import type { OutboxOpEdit, OutboxOpSend } from "../db/schema.ts";
import { threadsRepo } from "../db/threadsRepo.ts";
import type { Chat, Message, SyncResponse } from "../types/api.ts";
import { applyDelta, pullDelta } from "./deltaApplier.ts";
import {
	isLocallyTombstoned,
	resetLocalTombstones,
} from "./outbox/tombstones.ts";

vi.mock("@fastchat/shared/api", () => ({
	getSync: vi.fn(),
	sendMessage: vi.fn(),
	editMessage: vi.fn(),
	deleteMessage: vi.fn(),
	uploadFile: vi.fn(),
}));

import { getSync } from "@fastchat/shared/api";
import type { Mock } from "vitest";

const getSyncMock = getSync as Mock;

function chat(id: string, name: string, memberIds: string[] = []): Chat {
	return {
		id,
		type: id === "self" ? "self" : "group",
		name,
		ownerId: "alice:test",
		members: memberIds.map((id) => ({ id, nick: id })),
		createdAt: "2026-08-30T09:00:00.000Z",
	};
}

function msg(id: string, text: string, editedAt?: string): Message {
	return {
		id,
		chatId: "chat-1",
		fromId: "alice:test",
		fromNick: "alice",
		text,
		createdAt: "2026-08-30T09:00:00.000Z",
		...(editedAt === undefined ? {} : { editedAt }),
	};
}

function sendOp(overrides: Partial<OutboxOpSend> = {}): OutboxOpSend {
	return {
		kind: "send",
		opId: "send-op",
		chatId: "chat-1",
		msgId: "m1",
		text: "queued send",
		pendingFileClientIds: [],
		createdAt: "2026-08-30T09:00:00.000Z",
		attempts: 0,
		...overrides,
	};
}

function editOp(overrides: Partial<OutboxOpEdit> = {}): OutboxOpEdit {
	return {
		kind: "edit",
		opId: "edit-op",
		chatId: "chat-1",
		messageId: "m1",
		text: "local edit",
		pendingFileClientIds: [],
		keptFileIds: [],
		filesToRemove: [],
		clientEditedAt: "2026-08-30T10:00:00.000Z",
		createdAt: "2026-08-30T09:30:00.000Z",
		attempts: 0,
		...overrides,
	};
}

function delta(overrides: Partial<SyncResponse> = {}): SyncResponse {
	return {
		serverNow: "2026-08-30T11:00:00.000Z",
		chats: [],
		deletedChats: [],
		messages: [],
		deletedMessages: [],
		...overrides,
	};
}

beforeEach(() => {
	setActiveAccountKey("alice:test");
	resetLocalTombstones();
});

describe("applyDelta", () => {
	it("upserts chats and messages without advancing the cursor", async () => {
		const cursorBefore = await metaRepo.getLastSyncedAt();

		await applyDelta(
			delta({
				chats: [chat("chat-1", "room", ["alice:test"])],
				messages: [msg("m1", "hello"), msg("m2", "world")],
			}),
		);

		expect(await chatsRepo.getById("chat-1")).toMatchObject({ name: "room" });

		const stored = await messagesRepo.getByChat("chat-1");
		expect(stored.map((m) => m.text)).toEqual(["hello", "world"]);
		// The sync engine owns the cursor: a page may still have a
		// continuation and must not jump over it.
		expect(await metaRepo.getLastSyncedAt()).toBe(cursorBefore);
	});

	it("removes deleted chats and applies deleted messages", async () => {
		await applyDelta(
			delta({ chats: [chat("gone", "gone")], messages: [msg("m1", "hello")] }),
		);

		await applyDelta(
			delta({
				deletedChats: [{ chatId: "gone", deletedAt: "2026-08-30T10:00:00Z" }],
				deletedMessages: [
					{
						chatId: "chat-1",
						messageId: "m1",
						deletedAt: "2026-08-30T10:00:00Z",
					},
				],
			}),
		);

		expect(await chatsRepo.getById("gone")).toBeUndefined();

		const stored = await messagesRepo.getByChat("chat-1");
		expect(stored).toHaveLength(1);
		expect(stored[0].id).toBe("m1");
		expect(stored[0].status).toBe("deleted");
	});

	// A member that left a group and came back is in the chat list again.
	// The tombstone of the earlier removal must not delete it.
	it("keeps a chat that was removed and added again", async () => {
		await applyDelta(
			delta({
				chats: [chat("chat-1", "room", ["alice:test"])],
				deletedChats: [{ chatId: "chat-1", deletedAt: "2026-08-30T10:00:00Z" }],
			}),
		);

		expect(await chatsRepo.getById("chat-1")).toMatchObject({ name: "room" });
	});

	// The messages of the threads live in their own store: they must not end
	// up in the chat feed.
	it("stores the thread messages in the thread store", async () => {
		const { threadMessagesRepo } = await import("../db/threadMessagesRepo.ts");

		await applyDelta(
			delta({
				messages: [msg("m1", "hello")],
				threadMessages: [{ ...msg("tm1", "in the thread"), threadId: "th1" }],
			}),
		);

		const chatMessages = await messagesRepo.getByChat("chat-1");
		expect(chatMessages.map((m) => m.id)).toEqual(["m1"]);

		const threadMessage = await threadMessagesRepo.getById("th1", "tm1");
		expect(threadMessage?.text).toBe("in the thread");
	});

	it("counts a synced thread reply once in the thread record", async () => {
		// The "N replies" link reads threads.messageCount; nothing bumped it for
		// synced messages, and a delta replay must not count the same row twice.
		await threadsRepo.upsert({
			id: "th1",
			chatId: "chat-1",
			parentMessageId: "parent",
			parentMessageText: "",
			parentMessageFrom: "bob",
			createdAt: "2026-08-30T09:00:00.000Z",
			messageCount: 0,
		});
		const payload = delta({
			threadMessages: [{ ...msg("tm1", "reply"), threadId: "th1" }],
		});

		await applyDelta(payload);
		expect((await threadsRepo.getById("th1"))?.messageCount).toBe(1);

		await applyDelta(payload);
		expect((await threadsRepo.getById("th1"))?.messageCount).toBe(1);
	});

	it("patches online status of chat members", async () => {
		await applyDelta(
			delta({
				chats: [chat("chat-1", "room", ["alice:test", "bob:test"])],
			}),
		);

		await applyDelta(delta({ onlineStatus: { "bob:test": true } }));

		const stored = await chatsRepo.getById("chat-1");
		const bob = stored?.members.find((m) => m.id === "bob:test");
		expect(bob?.online).toBe(true);
		const alice = stored?.members.find((m) => m.id === "alice:test");
		expect(alice?.online).toBeUndefined();
	});

	it("keeps the local queued send and skips the server record", async () => {
		await messagesRepo.upsert({ ...msg("m1", "local queued text") }, "queued");
		await outboxRepo.enqueue(sendOp());

		await applyDelta(delta({ messages: [msg("m1", "server text")] }));

		const stored = await messagesRepo.getById("chat-1", "m1");
		expect(stored?.status).toBe("queued");
		expect(stored?.text).toBe("local queued text");
	});

	it("keeps a local failed message", async () => {
		await messagesRepo.upsert({ ...msg("m1", "failed text") }, "failed");

		await applyDelta(delta({ messages: [msg("m1", "server text")] }));

		const stored = await messagesRepo.getById("chat-1", "m1");
		expect(stored?.status).toBe("failed");
		expect(stored?.text).toBe("failed text");
	});

	it("drops a queued edit beaten by a fresher server edit and cleans pending blobs", async () => {
		await pendingBlobsRepo.put({
			id: "blob-1",
			blob: new Blob(["x"]),
			name: "a.txt",
			mimeType: "text/plain",
			size: 1,
		});
		await outboxRepo.enqueue(editOp({ pendingFileClientIds: ["blob-1"] }));

		// Server edit is 1s newer than clientEditedAt.
		await applyDelta(
			delta({
				messages: [msg("m1", "server edit", "2026-08-30T10:00:01.000Z")],
			}),
		);

		expect(await outboxRepo.list()).toHaveLength(0);
		expect(await pendingBlobsRepo.get("blob-1")).toBeUndefined();

		const stored = await messagesRepo.getById("chat-1", "m1");
		expect(stored?.text).toBe("server edit");
	});

	it("keeps a queued edit when the local edit is newer", async () => {
		await outboxRepo.enqueue(editOp());

		await applyDelta(
			delta({
				messages: [msg("m1", "older server edit", "2026-08-30T09:59:00.000Z")],
			}),
		);

		expect(await outboxRepo.list()).toHaveLength(1);
	});

	it("keeps the local edit when the server copy has no (valid) editedAt", async () => {
		await messagesRepo.upsert({ ...msg("m1", "local edit") }, "sent");
		await outboxRepo.enqueue(
			editOp({ clientEditedAt: "2026-08-30T10:00:00.000Z" }),
		);

		await applyDelta(
			delta({ messages: [msg("m1", "server edit", "not-a-date")] }),
		);

		// The server copy predates our unreflected edit: keep the local row
		// for replay instead of showing the stale text.
		expect(await outboxRepo.list()).toHaveLength(1);
		const stored = await messagesRepo.getById("chat-1", "m1");
		expect(stored?.text).toBe("local edit");
	});

	it("applies a tombstone over a queued send and drops the send op", async () => {
		// A delete for a message whose send is still queued used to be skipped
		// ("the server will replay it"), which resurrected the message for every
		// participant once the send arrived. The tombstone wins now.
		await messagesRepo.upsert({ ...msg("m1", "hello") }, "queued");
		await pendingBlobsRepo.put({
			id: "blob-1",
			blob: new Blob(["x"]),
			name: "a.txt",
			mimeType: "text/plain",
			size: 1,
		});
		await outboxRepo.enqueue(sendOp({ pendingFileClientIds: ["blob-1"] }));

		await applyDelta(
			delta({
				deletedMessages: [
					{
						chatId: "chat-1",
						messageId: "m1",
						deletedAt: "2026-08-30T10:00:00Z",
					},
				],
			}),
		);

		const stored = await messagesRepo.getById("chat-1", "m1");
		expect(stored?.status).toBe("deleted");
		expect(await outboxRepo.list()).toHaveLength(0);
		expect(await pendingBlobsRepo.get("blob-1")).toBeUndefined();
		expect(isLocallyTombstoned("m1")).toBe(true);
	});

	it("applies a tombstone that arrives after the send already left", async () => {
		// Reverse order: the send op is gone (it succeeded), only the row is
		// left. The tombstone must still hide it.
		await messagesRepo.upsert({ ...msg("m2", "hello") }, "sent");

		await applyDelta(
			delta({
				deletedMessages: [
					{
						chatId: "chat-1",
						messageId: "m2",
						deletedAt: "2026-08-30T10:00:00Z",
					},
				],
			}),
		);

		const stored = await messagesRepo.getById("chat-1", "m2");
		expect(stored?.status).toBe("deleted");
		expect(isLocallyTombstoned("m2")).toBe(true);
	});

	it("drops a queued edit and its staged blob when the message is deleted", async () => {
		await messagesRepo.upsert({ ...msg("m1", "hello") }, "sent");
		await pendingBlobsRepo.put({
			id: "blob-1",
			blob: new Blob(["x"]),
			name: "a.txt",
			mimeType: "text/plain",
			size: 1,
		});
		await outboxRepo.enqueue(editOp({ pendingFileClientIds: ["blob-1"] }));

		await applyDelta(
			delta({
				deletedMessages: [
					{
						chatId: "chat-1",
						messageId: "m1",
						deletedAt: "2026-08-30T10:00:00Z",
					},
				],
			}),
		);

		expect(await outboxRepo.list()).toHaveLength(0);
		expect(await pendingBlobsRepo.get("blob-1")).toBeUndefined();
		expect((await messagesRepo.getById("chat-1", "m1"))?.status).toBe(
			"deleted",
		);
	});

	it("drops a queued reaction and pin of a deleted message", async () => {
		await messagesRepo.upsert({ ...msg("m1", "hello") }, "sent");
		await chatsRepo.upsert({
			...chat("chat-1", "Group"),
			pinnedMessageIds: ["m1"],
		});
		await outboxRepo.enqueue({
			kind: "reaction",
			opId: "reaction-op",
			chatId: "chat-1",
			messageId: "m1",
			emoji: "👍",
			action: "add",
			previousReactions: [],
			createdAt: "2026-08-30T09:30:00.000Z",
			attempts: 0,
		});
		await outboxRepo.enqueue({
			kind: "pin",
			opId: "pin-op",
			chatId: "chat-1",
			messageId: "m1",
			pinned: true,
			previousPinned: false,
			createdAt: "2026-08-30T09:31:00.000Z",
			attempts: 0,
		});

		await applyDelta(
			delta({
				deletedMessages: [
					{
						chatId: "chat-1",
						messageId: "m1",
						deletedAt: "2026-08-30T10:00:00Z",
					},
				],
			}),
		);

		expect(await outboxRepo.list()).toHaveLength(0);
		expect((await chatsRepo.getById("chat-1"))?.pinnedMessageIds).toEqual([]);
	});

	it("does not re-pin a deleted message when the queued op was an unpin", async () => {
		await chatsRepo.upsert({
			...chat("chat-1", "Group"),
			pinnedMessageIds: ["m1"],
		});
		await messagesRepo.upsert({ ...msg("m1", "hello") }, "sent");
		await outboxRepo.enqueue({
			kind: "pin",
			opId: "pin-op",
			chatId: "chat-1",
			messageId: "m1",
			pinned: false,
			previousPinned: true,
			createdAt: "2026-08-30T09:31:00.000Z",
			attempts: 0,
		});

		await applyDelta(
			delta({
				deletedMessages: [
					{
						chatId: "chat-1",
						messageId: "m1",
						deletedAt: "2026-08-30T10:00:00Z",
					},
				],
			}),
		);

		expect(await outboxRepo.list()).toHaveLength(0);
		expect((await chatsRepo.getById("chat-1"))?.pinnedMessageIds).toEqual([]);
	});

	it("removes a redundant queued delete op when the server already deleted the message", async () => {
		await messagesRepo.upsert({ ...msg("m1", "hello") }, "sent");
		await outboxRepo.enqueue({
			kind: "delete",
			opId: "delete-op",
			chatId: "chat-1",
			messageId: "m1",
			createdAt: "2026-08-30T09:30:00.000Z",
			attempts: 0,
		});

		await applyDelta(
			delta({
				deletedMessages: [
					{
						chatId: "chat-1",
						messageId: "m1",
						deletedAt: "2026-08-30T10:00:00Z",
					},
				],
			}),
		);

		expect(await outboxRepo.list()).toHaveLength(0);

		const stored = await messagesRepo.getById("chat-1", "m1");
		expect(stored?.status).toBe("deleted");
	});

	it("keeps a local queued thread send and skips the server record", async () => {
		const { threadMessagesRepo } = await import("../db/threadMessagesRepo.ts");
		await threadMessagesRepo.upsert(
			{ ...msg("tm1", "local queued text") },
			"th1",
			"queued",
		);

		await applyDelta(
			delta({
				threadMessages: [{ ...msg("tm1", "server text"), threadId: "th1" }],
			}),
		);

		const stored = await threadMessagesRepo.getById("th1", "tm1");
		expect(stored?.status).toBe("queued");
		expect(stored?.text).toBe("local queued text");
	});

	it("does not overwrite a newer local thread edit with the server copy", async () => {
		const { threadMessagesRepo } = await import("../db/threadMessagesRepo.ts");
		await threadMessagesRepo.upsert(
			{ ...msg("tm1", "local thread edit") },
			"th1",
			"sent",
		);
		await outboxRepo.enqueue(editOp({ messageId: "tm1", threadId: "th1" }));

		await applyDelta(
			delta({
				threadMessages: [
					{
						...msg("tm1", "older server edit", "2026-08-30T09:59:00.000Z"),
						threadId: "th1",
					},
				],
			}),
		);

		expect(await outboxRepo.list()).toHaveLength(1);
		const stored = await threadMessagesRepo.getById("th1", "tm1");
		expect(stored?.text).toBe("local thread edit");
	});

	it("drops a queued thread edit beaten by a fresher server edit", async () => {
		const { threadMessagesRepo } = await import("../db/threadMessagesRepo.ts");
		await outboxRepo.enqueue(editOp({ messageId: "tm1", threadId: "th1" }));

		await applyDelta(
			delta({
				threadMessages: [
					{
						...msg("tm1", "server thread edit", "2026-08-30T10:00:01.000Z"),
						threadId: "th1",
					},
				],
			}),
		);

		expect(await outboxRepo.list()).toHaveLength(0);
		const stored = await threadMessagesRepo.getById("th1", "tm1");
		expect(stored?.text).toBe("server thread edit");
	});

	it("does not overwrite a newer local edit with the server copy", async () => {
		await messagesRepo.upsert({ ...msg("m1", "local edit") }, "sent");
		await outboxRepo.enqueue(editOp());

		await applyDelta(
			delta({
				messages: [msg("m1", "older server edit", "2026-08-30T09:59:00.000Z")],
			}),
		);

		expect(await outboxRepo.list()).toHaveLength(1);
		const stored = await messagesRepo.getById("chat-1", "m1");
		expect(stored?.text).toBe("local edit");
	});
});

describe("applyDelta reactionUpdates", () => {
	it("replaces reactions with the authoritative server aggregate", async () => {
		const { threadMessagesRepo } = await import("../db/threadMessagesRepo.ts");
		await messagesRepo.upsert({
			...msg("m1", "hello"),
			reactions: [{ emoji: "👍", count: 1 }],
		});
		await threadMessagesRepo.upsert(
			{ ...msg("tm1", "thread hello"), reactions: [{ emoji: "👍", count: 1 }] },
			"th1",
		);

		await applyDelta(
			delta({
				reactionUpdates: [
					{
						messageId: "m1",
						chatId: "chat-1",
						reactions: [{ emoji: "❤️", count: 3 }],
					},
					{
						messageId: "tm1",
						chatId: "chat-1",
						reactions: [{ emoji: "❤️", count: 2 }],
					},
				],
			}),
		);

		expect((await messagesRepo.getById("chat-1", "m1"))?.reactions).toEqual([
			{ emoji: "❤️", count: 3 },
		]);
		expect((await threadMessagesRepo.getById("th1", "tm1"))?.reactions).toEqual(
			[{ emoji: "❤️", count: 2 }],
		);
	});

	it("keeps a queued local reaction over the server snapshot", async () => {
		// The delta was built before the queued op was delivered: overwriting
		// would revert the optimistic aggregate until the replay lands.
		const optimistic = [{ emoji: "👍", count: 2, me: true }];
		await messagesRepo.upsert({ ...msg("m1", "hello"), reactions: optimistic });
		await outboxRepo.enqueue({
			kind: "reaction",
			opId: "reaction-op",
			chatId: "chat-1",
			messageId: "m1",
			emoji: "👍",
			action: "add",
			previousReactions: [{ emoji: "👍", count: 1 }],
			createdAt: "2026-08-30T09:30:00.000Z",
			attempts: 0,
		});

		await applyDelta(
			delta({
				messages: [
					{ ...msg("m1", "hello"), reactions: [{ emoji: "👍", count: 1 }] },
				],
				reactionUpdates: [
					{
						messageId: "m1",
						chatId: "chat-1",
						reactions: [{ emoji: "👍", count: 1 }],
					},
				],
			}),
		);

		// Both channels must preserve the optimistic row for the op to replay.
		expect((await messagesRepo.getById("chat-1", "m1"))?.reactions).toEqual(
			optimistic,
		);
		expect(await outboxRepo.list()).toHaveLength(1);
	});

	it("keeps a queued thread reaction over the server snapshot", async () => {
		const { threadMessagesRepo } = await import("../db/threadMessagesRepo.ts");
		const optimistic = [{ emoji: "🎉", count: 1, me: true }];
		await threadMessagesRepo.upsert(
			{ ...msg("tm1", "thread hello"), reactions: optimistic },
			"th1",
		);
		await outboxRepo.enqueue({
			kind: "reaction",
			opId: "reaction-op",
			chatId: "chat-1",
			messageId: "tm1",
			emoji: "🎉",
			action: "add",
			previousReactions: [],
			threadId: "th1",
			createdAt: "2026-08-30T09:30:00.000Z",
			attempts: 0,
		});

		await applyDelta(
			delta({
				threadMessages: [{ ...msg("tm1", "thread hello"), threadId: "th1" }],
				reactionUpdates: [
					{ messageId: "tm1", chatId: "chat-1", reactions: [] },
				],
			}),
		);

		expect((await threadMessagesRepo.getById("th1", "tm1"))?.reactions).toEqual(
			optimistic,
		);
		expect(await outboxRepo.list()).toHaveLength(1);
	});

	it("does not revive reactions of a deleted message", async () => {
		await messagesRepo.upsert({ ...msg("m1", "hello") }, "sent");

		await applyDelta(
			delta({
				deletedMessages: [
					{
						chatId: "chat-1",
						messageId: "m1",
						deletedAt: "2026-08-30T10:00:00Z",
					},
				],
				reactionUpdates: [
					{
						messageId: "m1",
						chatId: "chat-1",
						reactions: [{ emoji: "👍", count: 5 }],
					},
				],
			}),
		);

		const stored = await messagesRepo.getById("chat-1", "m1");
		expect(stored?.status).toBe("deleted");
		expect(stored?.reactions).toBeUndefined();
	});
});

describe("applyDelta readUpdates", () => {
	it("appends readers idempotently in both stores", async () => {
		const { threadMessagesRepo } = await import("../db/threadMessagesRepo.ts");
		await messagesRepo.upsertMany([msg("m1", "hello")]);
		await threadMessagesRepo.upsert(msg("m1", "hello"), "th1");

		const update = {
			messageId: "m1",
			chatId: "chat-1",
			userId: "bob:test",
			status: "read",
			readAt: "2026-08-30T10:00:00.000Z",
		};
		await applyDelta(delta({ readUpdates: [update, update] }));
		await applyDelta(
			delta({
				readUpdates: [
					{
						messageId: "m1",
						chatId: "chat-1",
						userId: "carol:test",
						status: "read",
						readAt: "2026-08-30T10:01:00.000Z",
					},
				],
			}),
		);

		const stored = await messagesRepo.getById("chat-1", "m1");
		expect(stored?.readBy).toEqual(["bob:test", "carol:test"]);
		expect(stored?.deliveryStatus).toBe("read");
		const threadStored = await threadMessagesRepo.getById("th1", "m1");
		expect(threadStored?.readBy).toEqual(["bob:test", "carol:test"]);
		expect(threadStored?.deliveryStatus).toBe("read");
	});

	it("never resurrects a locally-read state as unread", async () => {
		// useMessageReadStatuses marks the row read and queues the receipt
		// while offline; the next server snapshot predates the receipt and
		// carries no deliveryStatus/readBy. The local read must survive it.
		await messagesRepo.upsert({ ...msg("m1", "hello") }, "sent");
		await messagesRepo.markAsRead(["m1"]);
		await outboxRepo.enqueue({
			kind: "read",
			opId: "read-op",
			chatId: "chat-1",
			messageIds: ["m1"],
			createdAt: "2026-08-30T09:30:00.000Z",
			attempts: 0,
		});

		await applyDelta(delta({ messages: [msg("m1", "hello")] }));

		const stored = await messagesRepo.getById("chat-1", "m1");
		expect(stored?.deliveryStatus).toBe("read");
		// The queued receipt is still owed to the server.
		expect(await outboxRepo.list()).toHaveLength(1);
	});

	it("ignores entries that are not read receipts", async () => {
		await messagesRepo.upsertMany([msg("m1", "hello")]);

		await applyDelta(
			delta({
				readUpdates: [
					{
						messageId: "m1",
						chatId: "chat-1",
						userId: "bob:test",
						status: "delivered",
						readAt: "2026-08-30T10:00:00.000Z",
					},
				],
			}),
		);

		const stored = await messagesRepo.getById("chat-1", "m1");
		expect(stored?.readBy ?? []).toEqual([]);
		expect(stored?.deliveryStatus).not.toBe("read");
	});
});

describe("pullDelta", () => {
	it("falls back to the epoch since", async () => {
		getSyncMock.mockResolvedValue(delta());

		await pullDelta("tok", null);

		expect(getSyncMock).toHaveBeenCalledWith(
			"tok",
			"1970-01-01T00:00:00.000Z",
			undefined,
			undefined,
			undefined,
		);
	});

	it("forwards an existing since", async () => {
		getSyncMock.mockResolvedValue(delta());

		await pullDelta("tok", "2026-08-30T10:00:00.000Z");

		expect(getSyncMock).toHaveBeenCalledWith(
			"tok",
			"2026-08-30T10:00:00.000Z",
			undefined,
			undefined,
			undefined,
		);
	});
});

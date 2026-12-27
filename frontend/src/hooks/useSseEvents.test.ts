/* eslint-disable max-lines -- the SSE contract covers messages, calls, chat membership, presence and auth in one handler. */
import { notifications } from "@mantine/notifications";
import "../i18n.ts";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chatsRepo } from "../db/chatsRepo.ts";
import { setActiveAccountKey } from "../db/init.ts";
import { messagesRepo } from "../db/messagesRepo.ts";
import { threadMessagesRepo } from "../db/threadMessagesRepo.ts";
import { threadsRepo } from "../db/threadsRepo.ts";
import type { Chat, Message } from "../types/api.ts";

vi.mock("./useSse.ts", () => ({
	useSse: vi.fn(),
}));

vi.mock("@fastchat/shared/sync/syncEngine", () => ({
	scheduleSync: vi.fn(),
}));

// A rename of the active account has to reach the stored account too; the
// rest of the auth context is not touched by the event handler.
const updateAccountUser = vi.fn();
vi.mock("./useAuth.tsx", () => ({
	useAuth: () => ({ updateAccountUser }),
}));

// The local-lock state is the only part of the key module the notification
// path consults; everything else stays real.
vi.mock("@fastchat/shared/e2ee/keys", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@fastchat/shared/e2ee/keys")>();
	return {
		...actual,
		hasLocalLock: vi.fn(() => Promise.resolve(false)),
		isLocalLockUnlocked: vi.fn(() => false),
	};
});

const { useSse } = await import("./useSse.ts");
const { scheduleSync } = await import("@fastchat/shared/sync/syncEngine");
const { hasLocalLock, isLocalLockUnlocked } = await import(
	"@fastchat/shared/e2ee/keys"
);
const { useSseEvents } = await import("./useSseEvents.ts");

type Handler = (event: string, data: unknown) => Promise<void>;

function handler(): Handler {
	const calls = vi.mocked(useSse).mock.calls;
	if (calls.length === 0) throw new Error("useSse was not called");

	return calls[calls.length - 1][1] as Handler;
}

function baseParams(overrides: Record<string, unknown> = {}) {
	return {
		token: "tok",
		userId: "alice:test",
		addTypingUser: vi.fn(),
		clearTyping: vi.fn(),
		onTokenExpiring: vi.fn(async (_t: string) => {}),
		onTokenExpired: vi.fn(),
		...overrides,
	};
}

function msg(id: string): Message {
	return {
		id,
		chatId: "c1",
		fromId: "bob:test",
		fromNick: "bob",
		text: `text ${id}`,
		createdAt: "2026-01-01T00:00:00Z",
	};
}

function chat(): Chat {
	return {
		id: "c1",
		type: "group",
		name: "g",
		ownerId: "alice:test",
		members: [
			{ id: "alice:test", nick: "alice" },
			{ id: "bob:test", nick: "bob" },
		],
		createdAt: "2026-01-01T00:00:00Z",
	};
}

beforeEach(() => {
	setActiveAccountKey("alice:test");
	vi.clearAllMocks();
});

describe("useSseEvents", () => {
	it("stores new and updated messages", async () => {
		await chatsRepo.upsert(chat());
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("new_message", msg("m1"));
		await h("message_updated", { ...msg("m1"), text: "edited" });

		await waitFor(async () => {
			expect((await messagesRepo.getById("c1", "m1"))?.text).toBe("edited");
		});
	});

	it("stores a new message wrapped like the local server event", async () => {
		await chatsRepo.upsert(chat());
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("new_message", { message: msg("m-local") });

		await waitFor(async () => {
			expect(await messagesRepo.getById("c1", "m-local")).toBeTruthy();
		});
	});

	it("stores a flat federated new message", async () => {
		await chatsRepo.upsert(chat());
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("new_message", msg("m-fed"));

		await waitFor(async () => {
			expect(await messagesRepo.getById("c1", "m-fed")).toBeTruthy();
		});
	});

	it("ignores a malformed message payload instead of writing it", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("new_message", { message: { text: "no id" } });

		expect(warn).toHaveBeenCalled();
		const stored = (await messagesRepo.getAll()).find(
			(message) => message.text === "no id",
		);
		expect(stored).toBeUndefined();
		warn.mockRestore();
	});

	it("updates reaction aggregates in both stores", async () => {
		await messagesRepo.upsertMany([msg("m1")]);
		await threadMessagesRepo.upsert(msg("m1"), "th1");
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("message_reactions_updated", {
			messageId: "m1",
			reactions: [{ emoji: "👍", count: 2, me: true }],
		});

		await waitFor(async () => {
			expect((await messagesRepo.getById("c1", "m1"))?.reactions).toEqual([
				{ emoji: "👍", count: 2, me: true },
			]);
			expect(
				(await threadMessagesRepo.getById("th1", "m1"))?.reactions,
			).toEqual([{ emoji: "👍", count: 2, me: true }]);
		});
	});

	it("deletes messages from the chat or the thread", async () => {
		await messagesRepo.upsertMany([msg("m1")]);
		await threadMessagesRepo.upsert(msg("tm1"), "th1");
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("message_deleted", { chatId: "c1", messageId: "m1" });
		await h("message_deleted", { chatId: "c1", messageId: "tm1" });

		await waitFor(async () => {
			expect((await messagesRepo.getById("c1", "m1"))?.status).toBe("deleted");
			expect(await threadMessagesRepo.getById("th1", "tm1")).toBeTruthy();
			expect((await threadMessagesRepo.getById("th1", "tm1"))?.status).toBe(
				"deleted",
			);
		});
	});

	it("routes thread deletions by messageId even with a real chatId", async () => {
		await threadMessagesRepo.upsert(msg("tm1"), "th1");
		// knownThreadIds is empty: the old chatId-based routing would have
		// deleted from the wrong store.
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("message_deleted", { chatId: "c1", messageId: "tm1" });

		await waitFor(async () => {
			expect((await threadMessagesRepo.getById("th1", "tm1"))?.status).toBe(
				"deleted",
			);
		});
	});

	it("does not clobber a queued message with an incoming SSE copy", async () => {
		await chatsRepo.upsert(chat());
		await messagesRepo.upsert({ ...msg("m1"), text: "local queued" }, "queued");
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("new_message", msg("m1"));

		await waitFor(async () => {
			// The lifecycle stays queued so the outbox still finishes the
			// send; only the content follows the canonical server copy.
			const stored = await messagesRepo.getById("c1", "m1");
			expect(stored?.status).toBe("queued");
			expect(stored?.text).toBe("text m1");
		});
	});

	it("marks messages delivered in both stores", async () => {
		await messagesRepo.upsertMany([msg("m1")]);
		await threadMessagesRepo.upsert(msg("m1"), "th1");
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("message_delivered", { messageId: "m1" });

		await waitFor(async () => {
			expect((await messagesRepo.getById("c1", "m1"))?.deliveryStatus).toBe(
				"delivered",
			);
			expect(
				(await threadMessagesRepo.getById("th1", "m1"))?.deliveryStatus,
			).toBe("delivered");
		});
	});

	it("accumulates readers without duplicates", async () => {
		await messagesRepo.upsertMany([msg("m1")]);
		await threadMessagesRepo.upsert(msg("m1"), "th1");
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("message_read", { messageId: "m1", readerId: "bob:test" });
		await h("message_read", { messageId: "m1", readerId: "bob:test" });
		await h("message_read", { messageId: "m1", readerId: "carol:test" });

		await waitFor(async () => {
			expect((await messagesRepo.getById("c1", "m1"))?.readBy).toEqual([
				"bob:test",
				"carol:test",
			]);
			expect((await threadMessagesRepo.getById("th1", "m1"))?.readBy).toEqual([
				"bob:test",
				"carol:test",
			]);
		});
	});

	it("upserts chats on chat events and removes them on delete", async () => {
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		for (const event of [
			"chat_created",
			"chat_updated",
			"chat_member_added",
			"chat_member_removed",
		]) {
			await h(event, { ...chat(), name: `name ${event}` });
		}

		await waitFor(async () => {
			expect((await chatsRepo.getById("c1"))?.name).toBe(
				"name chat_member_removed",
			);
		});

		await h("chat_deleted", { chatId: "c1" });

		await waitFor(async () => {
			expect(await chatsRepo.getById("c1")).toBeUndefined();
		});
	});

	// The membership events carry the chat wrapped: { chatId, userId, chat }.
	// Reading the whole payload as a chat would write a record without an id.
	it("stores the chat of a membership event", async () => {
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("chat_member_added", {
			chatId: "c1",
			userId: "carol:test",
			chat: { ...chat(), name: "with carol" },
		});

		await waitFor(async () => {
			expect((await chatsRepo.getById("c1"))?.name).toBe("with carol");
		});
	});

	it("keeps unread and pin when a broadcast chat event arrives", async () => {
		await chatsRepo.upsert({
			...chat(),
			unreadCount: 3,
			pinnedAt: "2026-01-02T00:00:00Z",
		});
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		// Every chat_* event is a broadcast built without a viewer: no
		// pinnedAt and unreadCount 0. Neither may wipe the local per-user
		// state of the recipient.
		await h("chat_updated", { ...chat(), name: "renamed", unreadCount: 0 });
		await h("chat_member_added", {
			chatId: "c1",
			userId: "carol:test",
			chat: { ...chat(), name: "with carol", unreadCount: 0 },
		});

		await waitFor(async () => {
			const stored = await chatsRepo.getById("c1");
			expect(stored?.name).toBe("with carol");
			expect(stored?.unreadCount).toBe(3);
			expect(stored?.pinnedAt).toBe("2026-01-02T00:00:00Z");
		});
	});

	it("stores threads and thread messages", async () => {
		await chatsRepo.upsert(chat());
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("thread_created", {
			id: "th1",
			chatId: "c1",
			parentMessageId: "p1",
			parentMessageText: "p",
			parentMessageFrom: "bob",
			createdAt: "2026-01-01T00:00:00Z",
			messageCount: 0,
		});
		await h("thread_message_new", { threadId: "th1", message: msg("tm1") });

		await waitFor(async () => {
			expect(await threadsRepo.getById("th1")).toBeTruthy();
			expect(await threadMessagesRepo.getById("th1", "tm1")).toBeTruthy();
		});
	});

	it("updates member presence", async () => {
		await chatsRepo.upsert(chat());
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("user_status_changed", { userId: "bob:test", online: true });

		await waitFor(async () => {
			const members = (await chatsRepo.getById("c1"))?.members ?? [];
			expect(members.find((m) => m.id === "bob:test")?.online).toBe(true);
		});
	});

	it("stores the last-seen instant of an offline direct peer", async () => {
		await chatsRepo.upsert({ ...chat(), type: "private" });
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();
		const seen = "2026-12-02T10:00:00Z";

		await h("user_status_changed", {
			userId: "bob:test",
			online: false,
			lastSeenAt: seen,
		});

		await waitFor(async () => {
			const members = (await chatsRepo.getById("c1"))?.members ?? [];
			const bob = members.find((m) => m.id === "bob:test");
			expect(bob?.online).toBe(false);
			expect(bob?.lastSeenAt).toBe(seen);
		});

		await h("user_status_changed", { userId: "bob:test", online: true });

		await waitFor(async () => {
			const members = (await chatsRepo.getById("c1"))?.members ?? [];
			const bob = members.find((m) => m.id === "bob:test");
			expect(bob?.online).toBe(true);
			expect(bob?.lastSeenAt).toBeUndefined();
		});
	});

	it("updates member display names on user_updated", async () => {
		await chatsRepo.upsert(chat());
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("user_updated", {
			id: "bob:test",
			username: "bob",
			nick: "bob",
			displayName: "Bob B.",
		});

		await waitFor(async () => {
			const members = (await chatsRepo.getById("c1"))?.members ?? [];
			const bob = members.find((m) => m.id === "bob:test");
			expect(bob?.displayName).toBe("Bob B.");
			expect(bob?.nick).toBe("Bob B.");
		});
	});

	it("falls back to the nick when user_updated has no display name", async () => {
		await chatsRepo.upsert(chat());
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("user_updated", { id: "bob:test", nick: "bobby" });

		await waitFor(async () => {
			const members = (await chatsRepo.getById("c1"))?.members ?? [];
			expect(members.find((m) => m.id === "bob:test")?.nick).toBe("bobby");
		});
	});

	it("applies the own rename to the stored account", async () => {
		await chatsRepo.upsert(chat());
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("user_updated", {
			id: "alice:test",
			username: "alice",
			nick: "Alice A.",
			displayName: "Alice A.",
		});

		expect(updateAccountUser).toHaveBeenCalledWith({
			id: "alice:test",
			nick: "Alice A.",
		});
	});

	it("applies a role change to the stored account", async () => {
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("user_role_updated", { id: "alice:test", isAdmin: true });

		expect(updateAccountUser).toHaveBeenCalledWith({
			id: "alice:test",
			isAdmin: true,
		});
	});

	it("leaves the stored account alone when another member's role changes", async () => {
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("user_role_updated", { id: "bob:test", isAdmin: true });

		expect(updateAccountUser).not.toHaveBeenCalled();
	});

	it("leaves the stored account alone when another member renames", async () => {
		await chatsRepo.upsert(chat());
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("user_updated", {
			id: "bob:test",
			username: "bob",
			nick: "Bob B.",
			displayName: "Bob B.",
		});

		expect(updateAccountUser).not.toHaveBeenCalled();
	});

	it("routes the call events to the call manager", async () => {
		const callManager = {
			handleIncoming: vi.fn(),
			handleAccepted: vi.fn(),
			handleEnded: vi.fn(),
			handleIce: vi.fn(),
		};

		await chatsRepo.upsert({ ...chat(), id: "chat-1" });
		renderHook(() => useSseEvents(baseParams({ callManager })));
		const h = handler();

		await h("call_incoming", {
			callId: "c-1",
			chatId: "chat-1",
			offer: "offer-sdp",
			from: { id: "bob:test", nick: "bob" },
		});
		await h("call_accepted", { callId: "c-1", answer: "a" });
		await h("call_ended", { callId: "c-1", reason: "hangup" });
		await h("call_ice", { callId: "c-1", candidate: {} });

		expect(callManager.handleIncoming).toHaveBeenCalledWith({
			callId: "c-1",
			chatId: "chat-1",
			offer: "offer-sdp",
			from: { id: "bob:test", nick: "bob" },
		});
		expect(callManager.handleAccepted).toHaveBeenCalledWith({
			callId: "c-1",
			answer: "a",
		});
		expect(callManager.handleEnded).toHaveBeenCalledWith({
			callId: "c-1",
			reason: "hangup",
		});
		expect(callManager.handleIce).toHaveBeenCalledWith({
			callId: "c-1",
			candidate: {},
		});
	});

	it("ignores the call events without a call manager", async () => {
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("call_incoming", { callId: "c-1" });
	});

	it("forwards typing events", async () => {
		const addTypingUser = vi.fn();
		const clearTyping = vi.fn();
		renderHook(() => useSseEvents(baseParams({ addTypingUser, clearTyping })));
		const h = handler();

		await h("typing", { chatId: "c1", userId: "bob:test", nick: "bob" });
		await h("typing_stop", { chatId: "c1", userId: "bob:test" });

		expect(addTypingUser).toHaveBeenCalledWith({
			chatId: "c1",
			userId: "bob:test",
			nick: "bob",
		});
		expect(clearTyping).toHaveBeenCalledWith("c1", "bob:test");
	});

	it("renews the token with the current value and signals expiry", async () => {
		const onTokenExpiring = vi.fn(async (_t: string) => {});
		const onTokenExpired = vi.fn();
		const { rerender } = renderHook(
			({ token }) =>
				useSseEvents(baseParams({ token, onTokenExpiring, onTokenExpired })),
			{ initialProps: { token: "t1" } },
		);
		rerender({ token: "t2" });
		const h = handler();

		await h("token_expiring", {});

		expect(onTokenExpiring).toHaveBeenCalledWith("t2");

		await h("token_expired", {});

		expect(onTokenExpired).toHaveBeenCalledTimes(1);
	});

	it("schedules a sync when the stream closes", async () => {
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("sse_closed", {});

		expect(vi.mocked(scheduleSync)).toHaveBeenCalledTimes(1);
	});

	it("schedules a sync on a hub resync marker", async () => {
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("resync", { dropped: 3 });

		expect(vi.mocked(scheduleSync)).toHaveBeenCalledTimes(1);
	});

	it("catches up with a sync after a silent reconnect", async () => {
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		// The first connection belongs to the login: its sync already ran.
		await h("connected", null);
		expect(vi.mocked(scheduleSync)).not.toHaveBeenCalled();

		// A reconnect within the same EventSource effect delivered nothing
		// while the socket was down.
		await h("connected", null);
		expect(vi.mocked(scheduleSync)).toHaveBeenCalledTimes(1);
	});

	it("counts thread messages once in the thread record", async () => {
		await chatsRepo.upsert(chat());
		await threadsRepo.upsert({
			id: "th1",
			chatId: "c1",
			parentMessageId: "p1",
			parentMessageText: "p",
			parentMessageFrom: "bob",
			createdAt: "2026-01-01T00:00:00Z",
			messageCount: 0,
		});
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("thread_message_new", { threadId: "th1", message: msg("tm1") });
		// A replayed event must not inflate the counter.
		await h("thread_message_new", { threadId: "th1", message: msg("tm1") });

		await waitFor(async () => {
			expect((await threadsRepo.getById("th1"))?.messageCount).toBe(1);
		});
	});

	it("drops events of a previous account after a switch", async () => {
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		// The tab switched to another account while the event was queued.
		setActiveAccountKey("bob:test");
		await h("new_message", msg("m1"));

		expect(await messagesRepo.getById("c1", "m1")).toBeUndefined();
	});

	it("shows a bot answer notification when the local lock is open", async () => {
		const show = vi.spyOn(notifications, "show");
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("bot_callback_answer", { text: "answer", showAlert: false });
		await waitFor(() => {
			expect(show).toHaveBeenCalledWith(
				expect.objectContaining({ message: "answer" }),
			);
		});
		show.mockRestore();
	});

	it("suppresses bot answer notifications while the local lock is closed", async () => {
		vi.mocked(hasLocalLock).mockResolvedValueOnce(true);
		vi.mocked(isLocalLockUnlocked).mockReturnValueOnce(false);
		const show = vi.spyOn(notifications, "show");
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("bot_callback_answer", { text: "secret", showAlert: false });
		// The handler is fire-and-forget; give it a turn to settle.
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(show).not.toHaveBeenCalled();
		show.mockRestore();
	});

	it("ignores unknown events", async () => {
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("something_else", {});
	});
});

describe("group call events", () => {
	function call(status: "active" | "ended") {
		return {
			id: "gc1",
			chatId: "c1",
			room: "chat:c1",
			status,
			startedBy: "bob:test",
			startedAt: "2026-01-01T00:00:00Z",
			endedAt: status === "ended" ? "2026-01-01T00:05:00Z" : undefined,
			participantCount: 2,
			peakParticipants: 3,
		};
	}

	async function seedCard() {
		await chatsRepo.upsert(chat());
		await messagesRepo.upsert({
			...msg("card"),
			kind: "group_call",
			callId: "gc1",
		});
	}

	it("uses the server-provided starter name in the in-app notice", async () => {
		const show = vi.spyOn(notifications, "show");
		await seedCard();
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("group_call_started", {
			call: call("active"),
			cardMessageId: "card",
			startedByName: "Bob Remote",
		});

		expect(show).toHaveBeenCalledWith({
			id: "group-call-started",
			message: "Bob Remote started a call in g",
		});
		show.mockRestore();
	});

	it("falls back to the local member nick without startedByName", async () => {
		const show = vi.spyOn(notifications, "show");
		await seedCard();
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("group_call_started", {
			call: call("active"),
			cardMessageId: "card",
		});

		expect(show).toHaveBeenCalledWith({
			id: "group-call-started",
			message: "bob started a call in g",
		});
		show.mockRestore();
	});

	it("falls back to the local member nick for an empty startedByName", async () => {
		const show = vi.spyOn(notifications, "show");
		await seedCard();
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("group_call_started", {
			call: call("active"),
			cardMessageId: "card",
			startedByName: "",
		});

		expect(show).toHaveBeenCalledWith({
			id: "group-call-started",
			message: "bob started a call in g",
		});
		show.mockRestore();
	});

	it("does not show a raw starter id instead of the local nick", async () => {
		const show = vi.spyOn(notifications, "show");
		await seedCard();
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("group_call_started", {
			call: call("active"),
			cardMessageId: "card",
			startedByName: "bob:test",
		});

		expect(show).toHaveBeenCalledWith({
			id: "group-call-started",
			message: "bob started a call in g",
		});
		show.mockRestore();
	});

	it("reuses one toast with fresh text for a repeated group call notice", async () => {
		const show = vi.spyOn(notifications, "show");
		const update = vi.spyOn(notifications, "update");
		await seedCard();
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("group_call_started", {
			call: call("active"),
			cardMessageId: "card",
			startedByName: "Bob Remote",
		});
		await h("group_call_started", {
			call: call("active"),
			cardMessageId: "card",
			startedByName: "Bob Remote",
		});

		// The same id keeps Mantine from stacking toasts; the update
		// refreshes the text instead.
		expect(show).toHaveBeenCalledTimes(2);
		expect(show).toHaveBeenCalledWith({
			id: "group-call-started",
			message: "Bob Remote started a call in g",
		});
		expect(update).toHaveBeenCalledWith({
			id: "group-call-started",
			message: "Bob Remote started a call in g",
		});
		show.mockRestore();
		update.mockRestore();
	});

	it("dedups repeated bot answers into one toast", async () => {
		const show = vi.spyOn(notifications, "show");
		const update = vi.spyOn(notifications, "update");
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("bot_callback_answer", { text: "answer", showAlert: false });
		await h("bot_callback_answer", { text: "answer", showAlert: false });

		await waitFor(() => {
			expect(show).toHaveBeenCalledTimes(2);
		});
		expect(show).toHaveBeenCalledWith(
			expect.objectContaining({ id: "bot-callback-answer" }),
		);
		expect(update).toHaveBeenCalledWith(
			expect.objectContaining({ id: "bot-callback-answer" }),
		);
		show.mockRestore();
		update.mockRestore();
	});

	it("patches the chat badge and the card on start and end", async () => {
		await seedCard();
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("group_call_started", {
			call: call("active"),
			cardMessageId: "card",
		});
		expect((await chatsRepo.getById("c1"))?.activeGroupCall?.id).toBe("gc1");
		expect((await messagesRepo.getById("c1", "card"))?.groupCall?.status).toBe(
			"active",
		);

		await h("group_call_updated", call("active"));
		await h("group_call_ended", call("ended"));

		expect((await chatsRepo.getById("c1"))?.activeGroupCall).toBeUndefined();
		expect((await messagesRepo.getById("c1", "card"))?.groupCall?.status).toBe(
			"ended",
		);
	});

	it("forwards key versions without storing them", async () => {
		const onGroupCallKey = vi.fn();
		renderHook(() => useSseEvents(baseParams({ onGroupCallKey })));
		const h = handler();

		const payload = {
			callId: "gc1",
			version: 3,
			envelopes: [{ deviceId: "d1", ciphertext: "x" }],
		};
		await h("group_call_key", payload);

		expect(onGroupCallKey).toHaveBeenCalledWith(payload);
		expect(JSON.stringify(await messagesRepo.getAll())).not.toContain(
			"ciphertext",
		);
	});

	it("ignores malformed payloads", async () => {
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("group_call_updated", { call: { id: "gc1" } });
		await h("group_call_updated", null);
		await h("group_call_started", undefined);
		expect(await chatsRepo.getById("c1")).toBeUndefined();
	});
	it("persists connected state across callback-only rerenders and resets it on token change", async () => {
		const { rerender } = renderHook(
			({ token, cb }: { token: string; cb: () => void }) =>
				useSseEvents(baseParams({ token, onTokenExpired: cb })),
			{ initialProps: { token: "tok", cb: vi.fn() } },
		);
		await handler()("connected", {});
		expect(vi.mocked(scheduleSync)).not.toHaveBeenCalled();

		rerender({ token: "tok", cb: vi.fn() });
		await handler()("connected", {});
		expect(vi.mocked(scheduleSync)).toHaveBeenCalledTimes(1);

		rerender({ token: "tok2", cb: vi.fn() });
		await handler()("connected", {});
		expect(vi.mocked(scheduleSync)).toHaveBeenCalledTimes(1);
		await handler()("connected", {});
		expect(vi.mocked(scheduleSync)).toHaveBeenCalledTimes(2);
	});
});

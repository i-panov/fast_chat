import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chatsRepo } from "../db/chatsRepo.ts";
import { setActiveAccountKey } from "../db/init.ts";
import { messagesRepo } from "../db/messagesRepo.ts";
import { threadMessagesRepo } from "../db/threadMessagesRepo.ts";
import type { Chat, Message } from "../types/api.ts";

vi.mock("@fastchat/shared/api", () => ({
	markMessagesRead: vi.fn(),
}));

vi.mock("@fastchat/shared/sync/syncEngine", () => ({
	scheduleSync: vi.fn(),
}));

vi.mock("./useAuth.tsx", () => ({
	useAuth: () => ({
		activeAccount: {
			user: { id: "alice:test", nick: "alice" },
			token: "tok",
			email: "a@example.com",
			expiresAt: "2027-01-01T00:00:00Z",
		},
	}),
}));

const { markMessagesRead } = await import("@fastchat/shared/api");
const { scheduleSync } = await import("@fastchat/shared/sync/syncEngine");
const { useMessageReadStatuses } = await import("./useMessageReadStatuses.ts");

function chat(unreadCount: number): Chat {
	return {
		id: "c1",
		type: "private",
		name: "",
		ownerId: "alice:test",
		members: [
			{ id: "alice:test", nick: "alice" },
			{ id: "bob:test", nick: "bob" },
		],
		createdAt: "2026-01-01T00:00:00Z",
		unreadCount,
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

function mockMark() {
	return vi.mocked(markMessagesRead);
}

beforeEach(() => {
	setActiveAccountKey("alice:test");
	vi.clearAllMocks();
	mockMark().mockResolvedValue({ status: "ok" });
});

describe("useMessageReadStatuses", () => {
	it("flushes a batch after the debounce", async () => {
		await messagesRepo.upsertMany([msg("m1"), msg("m2")]);
		const { result } = renderHook(() =>
			useMessageReadStatuses({ token: "tok", chatId: "c1" }),
		);

		act(() => {
			result.current.markVisibleAsRead(["m1", "m2"]);
		});
		expect(mockMark()).not.toHaveBeenCalled();

		await waitFor(() => {
			expect(mockMark()).toHaveBeenCalledWith("tok", "c1", ["m1", "m2"]);
		});
		expect((await messagesRepo.getById("c1", "m1"))?.deliveryStatus).toBe(
			"read",
		);
	});

	it("clears the chat badge after a successful read", async () => {
		await chatsRepo.upsert(chat(3));
		await messagesRepo.upsertMany([msg("m1")]);
		const { result } = renderHook(() =>
			useMessageReadStatuses({ token: "tok", chatId: "c1" }),
		);

		act(() => {
			result.current.markVisibleAsRead(["m1"]);
		});

		await waitFor(async () => {
			expect((await chatsRepo.getById("c1"))?.unreadCount).toBe(0);
		});
		expect(vi.mocked(scheduleSync)).toHaveBeenCalled();
	});

	it("clears the chat badge for a thread read as well", async () => {
		await chatsRepo.upsert(chat(2));
		await threadMessagesRepo.upsert(msg("tm1"), "th1");
		const { result } = renderHook(() =>
			useMessageReadStatuses({ token: "tok", chatId: "c1", isInThread: true }),
		);

		act(() => {
			result.current.markVisibleAsRead(["tm1"]);
		});

		await waitFor(async () => {
			expect((await chatsRepo.getById("c1"))?.unreadCount).toBe(0);
		});
		expect(vi.mocked(scheduleSync)).toHaveBeenCalled();
	});

	it("marks thread messages in thread mode", async () => {
		await threadMessagesRepo.upsert(msg("tm1"), "th1");
		const { result } = renderHook(() =>
			useMessageReadStatuses({ token: "tok", chatId: "c1", isInThread: true }),
		);

		act(() => {
			result.current.markVisibleAsRead(["tm1"]);
		});

		await waitFor(async () => {
			expect(
				(await threadMessagesRepo.getById("th1", "tm1"))?.deliveryStatus,
			).toBe("read");
		});
	});

	it("flushes immediately at the batch limit", async () => {
		const { result } = renderHook(() =>
			useMessageReadStatuses({ token: "tok", chatId: "c1" }),
		);
		const ids = Array.from({ length: 51 }, (_, i) => `m${i}`);

		act(() => {
			result.current.markVisibleAsRead(ids);
		});

		await waitFor(() => {
			expect(mockMark()).toHaveBeenCalledTimes(1);
		});
		expect(mockMark().mock.calls[0][2]).toHaveLength(50);

		// The 51st ID is not dropped: the leftover tail schedules its own
		// flush after the first batch succeeds.
		await waitFor(() => {
			expect(mockMark()).toHaveBeenCalledTimes(2);
		});
		const allSent = mockMark().mock.calls.flatMap((c) => c[2]);
		expect(allSent).toHaveLength(51);
		expect(new Set(allSent).size).toBe(51);
	});

	it("requeues on failure and backs off after 429", async () => {
		mockMark().mockRejectedValueOnce(new Error("429 retry-after:1"));
		const { result } = renderHook(() =>
			useMessageReadStatuses({ token: "tok", chatId: "c1" }),
		);

		act(() => {
			result.current.markVisibleAsRead(["m1"]);
		});

		await waitFor(() => {
			expect(mockMark()).toHaveBeenCalledTimes(1);
		});

		// Backoff active: a plain debounce window is not enough for the retry.
		mockMark().mockResolvedValue({ status: "ok" });
		act(() => {
			result.current.markVisibleAsRead(["m2"]);
		});
		await new Promise((r) => setTimeout(r, 500));
		expect(mockMark()).toHaveBeenCalledTimes(1);

		await waitFor(
			() => {
				expect(mockMark()).toHaveBeenCalledTimes(2);
			},
			{ timeout: 3000 },
		);
	});

	it("drops pending receipts when the active identity changes", async () => {
		vi.useFakeTimers();
		try {
			const { result, rerender } = renderHook(
				({ token }: { token: string }) =>
					useMessageReadStatuses({ token, chatId: "c1" }),
				{ initialProps: { token: "tok-old" } },
			);

			act(() => {
				result.current.markVisibleAsRead(["m1"]);
			});
			rerender({ token: "tok-new" });
			await act(async () => {
				await vi.advanceTimersByTimeAsync(1000);
			});

			expect(mockMark()).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it("ignores calls without an identity", () => {
		const { result } = renderHook(() =>
			useMessageReadStatuses({ token: undefined, chatId: null }),
		);

		act(() => {
			result.current.markVisibleAsRead(["m1"]);
		});

		expect(mockMark()).not.toHaveBeenCalled();
	});

	it("flushes the pending queue on unmount instead of dropping it", async () => {
		const { result, unmount } = renderHook(() =>
			useMessageReadStatuses({ token: "tok", chatId: "c1" }),
		);

		act(() => {
			result.current.markVisibleAsRead(["m1"]);
		});
		unmount();

		// Best-effort flush in the unmount cleanup: the queued read reaches
		// the server even though the debounce never fired.
		await waitFor(() => {
			expect(mockMark()).toHaveBeenCalledWith("tok", "c1", ["m1"]);
		});
	});

	it("retries a transient failure without a new visible range change", async () => {
		// The queue used to stay stuck after a network error until something
		// else called markVisibleAsRead.
		vi.useFakeTimers();
		try {
			mockMark().mockRejectedValueOnce(new Error("network down"));
			const { result } = renderHook(() =>
				useMessageReadStatuses({ token: "tok", chatId: "c1" }),
			);

			act(() => {
				result.current.markVisibleAsRead(["m1"]);
			});
			await act(async () => {
				await vi.advanceTimersByTimeAsync(400);
			});
			expect(mockMark()).toHaveBeenCalledTimes(1);

			mockMark().mockResolvedValue({ status: "ok" });
			await act(async () => {
				await vi.advanceTimersByTimeAsync(6000);
			});
			expect(mockMark()).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it("drops ids after a definitive client error instead of retrying", async () => {
		vi.useFakeTimers();
		try {
			mockMark().mockRejectedValue(new Error("http 403: forbidden"));
			const { result } = renderHook(() =>
				useMessageReadStatuses({ token: "tok", chatId: "c1" }),
			);

			act(() => {
				result.current.markVisibleAsRead(["m1"]);
			});
			await act(async () => {
				await vi.advanceTimersByTimeAsync(7000);
			});
			expect(mockMark()).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});

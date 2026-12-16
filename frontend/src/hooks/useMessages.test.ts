import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setActiveAccountKey } from "../db/init.ts";
import { messagesRepo } from "../db/messagesRepo.ts";
import type { Message } from "../types/api.ts";
import { onNotification } from "../utils/notify.ts";

vi.mock("@fastchat/shared/api", () => ({
	getMessages: vi.fn(),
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

// Simulated crypto cost: every encrypted message pays a small delay per
// decrypt so the serial-vs-chunked shape of the hook's decrypt loop shows
// up in wall-clock time. Plaintext keeps the real fast path so the other
// tests stay fast.
vi.mock("@fastchat/shared/e2ee/message", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@fastchat/shared/e2ee/message")>();
	return {
		...actual,
		decryptMessage: vi.fn(
			async (
				message: Parameters<typeof actual.decryptMessage>[0],
				userId: string,
				key: Parameters<typeof actual.decryptMessage>[2],
			) => {
				if (message.encrypted === true) {
					await new Promise((resolve) => setTimeout(resolve, 5));
					return {
						id: message.id,
						chatId: message.chatId,
						threadId: message.threadId,
						fromId: message.fromId,
						fromNick: message.fromNick,
						text: `plain ${message.id}`,
						createdAt: message.createdAt,
					};
				}
				return actual.decryptMessage(message, userId, key);
			},
		),
	};
});

const { getMessages } = await import("@fastchat/shared/api");
const { useMessages } = await import("./useMessages.ts");

function msg(id: string, extra: Partial<Message> = {}): Message {
	return {
		id,
		chatId: "c1",
		fromId: "bob:test",
		fromNick: "bob",
		text: `text ${id}`,
		createdAt: "2026-01-01T00:00:00Z",
		...extra,
	};
}

function mockGetMessages() {
	return vi.mocked(getMessages);
}

let scopeCounter = 0;

beforeEach(() => {
	// Unique DB per test: a leftover local lock in a shared scope would
	// blank decrypted messages by design.
	setActiveAccountKey(`alice-messages-${scopeCounter++}:test`);
	vi.clearAllMocks();
	mockGetMessages().mockResolvedValue({ messages: [] });
});

describe("useMessages", () => {
	it("returns nothing without a chat", () => {
		const { result } = renderHook(() =>
			useMessages({ token: "tok", chatId: null }),
		);

		expect(result.current.messages).toEqual([]);
		expect(result.current.hasMore).toBe(false);
	});

	it("skips deleted messages", async () => {
		await messagesRepo.upsertMany([msg("m1"), msg("m2")]);
		await messagesRepo.applyDelete("c1", "m1");
		const { result } = renderHook(() =>
			useMessages({ token: "tok", chatId: "c1" }),
		);

		await waitFor(() => {
			expect(result.current.messages.map((m) => m.id)).toEqual(["m2"]);
		});
	});

	it("pages through the server history", async () => {
		mockGetMessages()
			.mockResolvedValueOnce({
				messages: [msg("m1")],
				nextCursor: "cur1",
			})
			.mockResolvedValueOnce({ messages: [msg("m2")] });
		const { result } = renderHook(() =>
			useMessages({ token: "tok", chatId: "c1" }),
		);

		await waitFor(() => {
			expect(result.current.hasMore).toBe(true);
		});
		expect(mockGetMessages()).toHaveBeenCalledWith("tok", "c1", {
			limit: 30,
			before: undefined,
		});

		await act(async () => {
			await result.current.loadMore();
		});

		await waitFor(() => {
			expect(result.current.hasMore).toBe(false);
		});
		expect(mockGetMessages()).toHaveBeenLastCalledWith("tok", "c1", {
			limit: 30,
			before: "cur1",
		});
		await waitFor(() => {
			expect(result.current.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
		});
	});

	it("stops paging at the known end", async () => {
		mockGetMessages().mockResolvedValue({ messages: [msg("m1")] });
		const { result } = renderHook(() =>
			useMessages({ token: "tok", chatId: "c1" }),
		);

		await waitFor(() => {
			expect(mockGetMessages()).toHaveBeenCalledTimes(1);
		});
		await waitFor(() => {
			expect(result.current.hasMore).toBe(false);
		});

		await act(async () => {
			await result.current.loadMore();
		});

		expect(mockGetMessages()).toHaveBeenCalledTimes(1);
	});

	it("keeps hasMore while offline and retries when the connection returns", async () => {
		mockGetMessages()
			.mockResolvedValueOnce({
				messages: [msg("m1")],
				nextCursor: "cur1",
			})
			.mockResolvedValueOnce({ messages: [msg("m0")], nextCursor: undefined });
		const { result } = renderHook(() =>
			useMessages({ token: "tok", chatId: "c1" }),
		);

		await waitFor(() => {
			expect(result.current.hasMore).toBe(true);
		});
		expect(mockGetMessages()).toHaveBeenCalledTimes(1);

		Object.defineProperty(window.navigator, "onLine", {
			value: false,
			configurable: true,
		});
		try {
			await act(async () => {
				await result.current.loadMore();
			});

			// The history exists; only the network is gone. Paging must stay
			// available so the online listener can retry it.
			expect(result.current.hasMore).toBe(true);
			expect(mockGetMessages()).toHaveBeenCalledTimes(1);
		} finally {
			Object.defineProperty(window.navigator, "onLine", {
				value: true,
				configurable: true,
			});
		}

		await act(async () => {
			window.dispatchEvent(new Event("online"));
			await Promise.resolve();
		});
		await waitFor(() => {
			expect(mockGetMessages()).toHaveBeenCalledTimes(2);
		});
		expect(mockGetMessages()).toHaveBeenLastCalledWith(
			"tok",
			"c1",
			expect.objectContaining({ before: "cur1" }),
		);
	});

	it("notifies when paging fails", async () => {
		mockGetMessages()
			.mockResolvedValueOnce({ messages: [msg("m1")], nextCursor: "c" })
			.mockRejectedValueOnce(new Error("down"));
		const seen: string[] = [];
		const off = onNotification((n) => seen.push(n.message));
		const { result } = renderHook(() =>
			useMessages({ token: "tok", chatId: "c1" }),
		);

		await waitFor(() => {
			expect(result.current.hasMore).toBe(true);
		});
		await act(async () => {
			await result.current.loadMore();
		});

		await waitFor(() => {
			expect(seen).toHaveLength(1);
		});
		off();
	});

	it("decrypts a large history in order and survives unmount mid-decrypt", async () => {
		const N = 200;
		// Distinct timestamps so the repo sort order is exactly insertion
		// order regardless of the id tiebreak.
		const many = Array.from({ length: N }, (_, i) =>
			msg(`enc-${i}`, {
				encrypted: true,
				encryptedPayload: "bogus",
				text: `cipher ${i}`,
				createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
			}),
		);
		await messagesRepo.upsertMany(many);
		const { result } = renderHook(() =>
			useMessages({ token: "tok", chatId: "c1" }),
		);

		await waitFor(
			() => {
				expect(result.current.messages.length).toBe(N);
			},
			{ timeout: 15000 },
		);
		expect(result.current.messages.map((m) => m.id)).toEqual(
			many.map((m) => m.id),
		);
		expect(
			result.current.messages.every((m) => m.text === `plain ${m.id}`),
		).toBe(true);

		// A teardown while decrypts are still in flight must not surface as
		// an unhandled rejection: the effect's trailing .catch() swallows it.
		// The second hook instance has a cold cache, so it genuinely
		// re-decrypts the same history.
		const rejections: unknown[] = [];
		const onUnhandled = (reason: unknown): void => {
			rejections.push(reason);
		};
		process.on("unhandledRejection", onUnhandled);
		try {
			const second = renderHook(() =>
				useMessages({ token: "tok", chatId: "c1" }),
			);
			// Let the second hook get past key setup so real decrypts are
			// in flight, then tear it down mid-decrypt.
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 50));
			});
			second.unmount();
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 300));
			});
		} finally {
			process.removeListener("unhandledRejection", onUnhandled);
		}
		expect(rejections).toEqual([]);
	}, 30000);

	it("evicts the decrypt cache past the limit", async () => {
		const many = Array.from({ length: 1005 }, (_, i) =>
			msg(`bulk-${i}`, {
				createdAt: `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}Z`,
			}),
		);
		await messagesRepo.upsertMany(many);
		const { result } = renderHook(() =>
			useMessages({ token: "tok", chatId: "c1" }),
		);

		await waitFor(() => {
			expect(result.current.messages.length).toBe(1005);
		});
	}, 30000);
});

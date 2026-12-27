import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureShared, resetShared } from "../runtime.ts";
import type { Message } from "../types/api.ts";
import { forwardAttachments, forwardMessage } from "./forward.ts";

function makeMessage(overrides: Partial<Message> = {}): Message {
	return {
		id: "m1",
		chatId: "c1",
		fromId: "u1",
		fromNick: "User",
		text: "file",
		createdAt: "2026-01-01T00:00:00Z",
		files: [
			{
				id: "f1",
				mimeType: "application/octet-stream",
				size: 5,
				originalName: "small.bin",
				fileType: "file",
				url: "https://chat.test/f1",
			},
		],
		...overrides,
	};
}

const notify = vi.fn();
const createFile = vi.fn(
	(blob: Blob, name: string, mimeType: string) =>
		new File([blob], name, { type: mimeType }),
);
const createObjectUrl = vi.fn(() => "blob:created");
const revokeObjectUrl = vi.fn();

beforeEach(() => {
	resetShared();
	vi.clearAllMocks();
	vi.stubGlobal("location", { origin: "https://chat.test" });
	configureShared({
		crypto: {
			randomUUID: () => "uuid-1",
		} as never,
		files: { createFile, createObjectUrl, revokeObjectUrl },
		notifications: {
			notify,
			notifyOfflineHistoryOnce: vi.fn(),
		},
	});
});

afterEach(() => {
	resetShared();
	vi.unstubAllGlobals();
});

describe("forwardMessage", () => {
	it("rejects oversized attachments from metadata before fetch/decrypt", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const sendMessage = vi.fn();
		const message = makeMessage({
			files: [
				{
					id: "big",
					mimeType: "application/octet-stream",
					size: 101,
					originalName: "big.iso",
					fileType: "file",
					url: "https://chat.test/big",
				},
			],
		});
		const ok = await forwardMessage({
			targetChatId: "c2",
			message,
			token: "tok",
			maxFileBytes: 100,
			sendMessage,
		});
		expect(ok).toBe(false);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(sendMessage).not.toHaveBeenCalled();
		expect(notify).toHaveBeenCalledWith("error.fileTooLarge", {
			name: "big.iso",
		});
	});

	it("rejects a fetched file whose actual plaintext size exceeds the limit", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(() => Promise.resolve(new Response("123456"))),
		);
		const sendMessage = vi.fn();
		const ok = await forwardMessage({
			targetChatId: "c2",
			message: makeMessage(),
			token: "tok",
			maxFileBytes: 5,
			sendMessage,
		});
		expect(ok).toBe(false);
		expect(sendMessage).not.toHaveBeenCalled();
		expect(notify).toHaveBeenCalledWith("error.fileTooLarge", {
			name: "small.bin",
		});
		expect(createObjectUrl).not.toHaveBeenCalled();
	});

	it("forwards files within the limit with auth and cleans up on send failure", async () => {
		const fetchMock = vi.fn(() => Promise.resolve(new Response("hello")));
		vi.stubGlobal("fetch", fetchMock);
		const ok = await forwardMessage({
			targetChatId: "c2",
			message: makeMessage(),
			token: "tok",
			maxFileBytes: 5,
			sendMessage: () => Promise.resolve(false),
		});
		expect(ok).toBe(false);
		expect(fetchMock).toHaveBeenCalledWith("https://chat.test/f1", {
			headers: { Authorization: "Bearer tok" },
		});
		expect(createObjectUrl).toHaveBeenCalledTimes(1);
		expect(revokeObjectUrl).toHaveBeenCalledWith("blob:created");
		expect(notify).not.toHaveBeenCalled();
	});

	it("omits the bearer token for a cross-origin file URL", async () => {
		const fetchMock = vi.fn(() => Promise.resolve(new Response("hello")));
		vi.stubGlobal("fetch", fetchMock);
		await forwardMessage({
			targetChatId: "c2",
			message: makeMessage({
				files: [
					{
						id: "f1",
						mimeType: "application/octet-stream",
						size: 5,
						originalName: "small.bin",
						fileType: "file",
						url: "https://evil.test/f1",
					},
				],
			}),
			token: "tok",
			maxFileBytes: 5,
			sendMessage: () => Promise.resolve(false),
		});
		expect(fetchMock).toHaveBeenCalledWith("https://evil.test/f1", {
			headers: {},
		});
	});

	it("cleans up partially saved files when a later attachment is oversized", async () => {
		const message = makeMessage({
			files: [
				{
					id: "f1",
					mimeType: "application/octet-stream",
					size: 5,
					originalName: "small.bin",
					fileType: "file",
					url: "https://chat.test/f1",
				},
				{
					id: "f2",
					mimeType: "application/octet-stream",
					size: 3,
					originalName: "lying.bin",
					fileType: "file",
					url: "https://chat.test/f2",
				},
			],
		});
		const fetchSequence = vi
			.fn()
			.mockResolvedValueOnce(new Response("hello"))
			.mockResolvedValueOnce(new Response("123456"));
		vi.stubGlobal("fetch", fetchSequence);
		await expect(forwardAttachments(message, "tok", 5)).rejects.toThrow(
			"forward file is too large",
		);
		expect(revokeObjectUrl).toHaveBeenCalledWith("blob:created");
	});
});

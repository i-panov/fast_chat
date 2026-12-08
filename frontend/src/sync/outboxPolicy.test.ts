import { beforeEach, describe, expect, it, vi } from "vitest";
import { setActiveAccountKey } from "../db/init.ts";
import { messagesRepo } from "../db/messagesRepo.ts";
import { outboxRepo } from "../db/outboxRepo.ts";
import { pendingBlobsRepo } from "../db/pendingBlobsRepo.ts";
import type { OutboxOpSend } from "../db/schema.ts";
import { outbox } from "./outbox.ts";
import { extractRetryAfterMs, processOutbox } from "./outboxProcessor.ts";

vi.mock("../api.ts", () => ({
	getSync: vi.fn(),
	sendMessage: vi.fn(),
	editMessage: vi.fn(),
	deleteMessage: vi.fn(),
	uploadFile: vi.fn(),
	addMessageReaction: vi.fn(),
	removeMessageReaction: vi.fn(),
	pinMessage: vi.fn(),
	unpinMessage: vi.fn(),
	markMessagesRead: vi.fn(),
}));

import type { Mock } from "vitest";
import { sendMessage } from "../api.ts";

const sendMessageMock = sendMessage as Mock;

function sendOp(overrides: Partial<OutboxOpSend> = {}): OutboxOpSend {
	return {
		kind: "send",
		opId: "send-op-1",
		chatId: "chat-1",
		msgId: "m1",
		text: "hello",
		pendingFileClientIds: [],
		createdAt: "2026-08-30T09:00:00.000Z",
		attempts: 0,
		...overrides,
	};
}

beforeEach(() => {
	setActiveAccountKey("alice:test");
	vi.clearAllMocks();
	sendMessageMock.mockResolvedValue({ message: {} });
});

// Pin-тесты унификации outbox (3C.2): фиксируют поведение без его смены.
// Стиль — как в outboxProcessor.test.ts / outboxProcessor-edit-delete.test.ts.
describe("outbox policy pins (3C.2)", () => {
	it("cancel-during-backoff: отмена во время backoff-сна — операция не уходит", async () => {
		// Первый тик встаёт на transient-паузу (backoff владеет повтором);
		// отмена до повтора удаляет op — повторный тик ничего не отправляет.
		await messagesRepo.upsert(
			{
				id: "m1",
				chatId: "chat-1",
				fromId: "alice:test",
				fromNick: "alice",
				text: "hello",
				createdAt: "2026-08-30T09:00:00.000Z",
			},
			"queued",
		);
		await outboxRepo.enqueue(sendOp());
		sendMessageMock.mockRejectedValueOnce(new Error("network unavailable"));

		const paused = await processOutbox("tok");
		expect(paused.completed).toBe(false);
		expect(sendMessageMock).toHaveBeenCalledTimes(1);

		// Отмена — как doCancelSendMessage: убрать op и локальную строку.
		await outboxRepo.remove("send-op-1");
		await messagesRepo.remove("chat-1", "m1");

		sendMessageMock.mockResolvedValue({ message: {} });
		const after = await processOutbox("tok");
		expect(after.completed).toBe(true);
		expect(sendMessageMock).toHaveBeenCalledTimes(1);
		expect(await outboxRepo.list()).toHaveLength(0);
	});

	it("Retry-After parity: векторы extractRetryAfterMs сквозно откладывают, а не дропают", async () => {
		// Unit-векторы — те же, что покрыты в outboxProcessor.test.ts.
		expect(
			extractRetryAfterMs(new Error("http 429: slow down retry-after:2")),
		).toBe(2000);
		expect(extractRetryAfterMs(new Error("retry-after: 3600"))).toBe(300000);
		expect(
			extractRetryAfterMs(new Error("http 429: too many requests")),
		).toBeNull();

		// Сквозной тик: 429 c Retry-After ставит очередь на паузу —
		// op'ы остаются pending (не failed, не удалены), второй не тронут.
		await outboxRepo.enqueue(sendOp({ opId: "send-1", msgId: "m1" }));
		await outboxRepo.enqueue(sendOp({ opId: "send-2", msgId: "m2" }));
		sendMessageMock.mockRejectedValue(
			new Error("http 429: slow retry-after:2"),
		);

		const result = await processOutbox("tok");

		expect(result).toEqual({ completed: false, retryAfterMs: 2000 });
		expect(sendMessageMock).toHaveBeenCalledTimes(1);
		const ops = await outboxRepo.list();
		expect(ops).toHaveLength(2);
		expect(ops.every((o) => o.status === undefined)).toBe(true);
	});
});

// Direct unit tests for the Outbox public API (cancel/resetFailed): the
// cancel-during-backoff pin above covers the tick, these cover the methods.
describe("Outbox.cancel/resetFailed", () => {
	it("cancel removes a send op with staged blobs and reports true", async () => {
		await pendingBlobsRepo.put({
			id: "blob-1",
			blob: new Blob(["x"]),
			name: "a.txt",
			mimeType: "text/plain",
			size: 1,
		});
		await outboxRepo.enqueue(sendOp({ pendingFileClientIds: ["blob-1"] }));

		await expect(outbox.cancel("chat-1", "m1")).resolves.toBe(true);

		expect(await outboxRepo.list()).toHaveLength(0);
		expect(await pendingBlobsRepo.get("blob-1")).toBeUndefined();
	});

	it("cancel reports false when nothing is queued", async () => {
		await expect(outbox.cancel("chat-1", "nope")).resolves.toBe(false);
	});

	it("resetFailed clears a terminal failure for retry and reports true", async () => {
		await outboxRepo.enqueue({ ...sendOp(), status: "failed", attempts: 3 });

		await expect(outbox.resetFailed("chat-1", "m1")).resolves.toBe(true);

		const [op] = await outboxRepo.list();
		expect(op.status).toBeUndefined();
		expect(op.attempts).toBe(0);
	});

	it("resetFailed reports false when nothing failed", async () => {
		await expect(outbox.resetFailed("chat-1", "nope")).resolves.toBe(false);
	});
});

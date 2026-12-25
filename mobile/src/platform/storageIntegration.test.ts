import { configureShared, resetShared } from "@fastchat/shared/runtime";
import { writeOptimisticMessage } from "@fastchat/shared/storage/optimisticWrites";
import { applyReactionsState } from "@fastchat/shared/sync/messageStateMerges";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSqliteStorage, type MobileStorage } from "./sqliteStorage.ts";
import { createNodeSqliteProvider } from "./sqliteTestBackend.ts";

let storage: MobileStorage;
let notify: ReturnType<typeof vi.fn<() => void>>;

beforeEach(() => {
	resetShared();
	const provider = createNodeSqliteProvider();
	notify = vi.fn<() => void>();
	storage = createSqliteStorage(provider, { onChange: notify });
	configureShared({
		storage,
		changes: { notify },
		fileLifecycle: {
			dropReplacedLocalFileUrls: vi.fn(),
			releaseLocalFileUrls: vi.fn(),
			dropDecryptedFiles: vi.fn(async () => {}),
		},
	});
	storage.setActiveAccountKey("alice:test");
	notify.mockClear();
});

describe("mobile shared-storage integration scenarios", () => {
	it("writes an optimistic queued message with blobs and outbox atomically", async () => {
		await writeOptimisticMessage({
			message: {
				id: "m1",
				chatId: "c1",
				fromId: "alice:test",
				fromNick: "alice",
				text: "hello",
				createdAt: "2026-01-01T00:00:00.000Z",
			},
			storageThreadId: undefined,
			status: "queued",
			blobs: [
				{
					id: "b1",
					blob: new Blob(["file"]),
					name: "a.txt",
					mimeType: "text/plain",
					size: 4,
				},
			],
			op: {
				kind: "send",
				opId: "op1",
				chatId: "c1",
				msgId: "m1",
				text: "hello",
				pendingFileClientIds: ["b1"],
				createdAt: "2026-01-01T00:00:00.000Z",
				attempts: 0,
			},
		});

		expect((await storage.messages.getById("c1", "m1"))?.status).toBe("queued");
		expect(await storage.pendingBlobs.get("b1")).toBeDefined();
		expect((await storage.outbox.list()).map((op) => op.opId)).toEqual(["op1"]);
		expect(notify).toHaveBeenCalledTimes(1);
	});

	it("applies message reactions through the shared storage merger", async () => {
		await storage.messages.upsert({
			id: "m1",
			chatId: "c1",
			fromId: "alice:test",
			fromNick: "alice",
			text: "hello",
			createdAt: "2026-01-01T00:00:00.000Z",
		});
		await applyReactionsState("m1", [
			{ emoji: "👍", count: 2, me: true },
			{ emoji: "❤️", count: 1 },
		]);
		const row = await storage.messages.getById("c1", "m1");
		expect(row?.reactions).toEqual([
			{ emoji: "👍", count: 2, me: true },
			{ emoji: "❤️", count: 1 },
		]);
	});
});

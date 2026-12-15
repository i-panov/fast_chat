/* eslint-disable max-lines -- shared api mock mirrors the web api mock for E2EE key calls. */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chatsRepo } from "../db/chatsRepo.ts";
import { decryptedFilesRepo } from "../db/decryptedFilesRepo.ts";
import { getDB, setActiveAccountKey } from "../db/init.ts";
import { messagesRepo } from "../db/messagesRepo.ts";
import { metaRepo } from "../db/metaRepo.ts";
import { outboxRepo } from "../db/outboxRepo.ts";
import { pendingBlobsRepo } from "../db/pendingBlobsRepo.ts";
import type { StoredMessage } from "../db/schema.ts";
import { threadMessagesRepo } from "../db/threadMessagesRepo.ts";
import type { KeyPair } from "../e2ee/crypto.ts";
import { generateKeyPair } from "../e2ee/crypto.ts";
import { decryptedHashCacheKey } from "../e2ee/fileCache.ts";
import {
	clearLocalKeys,
	confirmNewKey,
	ensureAccountKeys,
} from "../e2ee/keys.ts";
import { decryptMessage } from "../e2ee/message.ts";
import type { PendingFile } from "../types/api.ts";

const keyStore = vi.hoisted(() => ({
	alice: null as KeyPair | null,
	bob: null as KeyPair | null,
}));

vi.mock("../api.ts", () => ({
	fileExistsByHash: vi.fn(() => Promise.resolve(false)),
	getChatInfo: vi.fn(() => Promise.reject(new Error("offline"))),
	uploadPublicKey: vi.fn(),
	getPublicKey: vi.fn((_token: string, userId: string) => {
		if (userId === "alice:test" && keyStore.alice !== null) {
			return { publicKey: keyStore.alice.publicKey, keyVersion: "v" };
		}
		if (userId === "bob:test" && keyStore.bob !== null) {
			return { publicKey: keyStore.bob.publicKey, keyVersion: "v" };
		}
		return { publicKey: "", keyVersion: "" };
	}),
	getKeyBackup: vi.fn(() => {
		throw new Error("http 404: no key backup");
	}),
	getSessions: vi.fn(() =>
		Promise.resolve({
			currentSessionId: "s1",
			sessions: [{ id: "s1", current: true }],
		}),
	),
	setKeyBackup: vi.fn(),
	deleteKeyBackup: vi.fn(),
}));

vi.mock("../../../packages/shared/src/api/index.ts", () => ({
	fileExistsByHash: vi.fn(() => Promise.resolve(false)),
	getChatInfo: vi.fn(() => Promise.reject(new Error("offline"))),
	uploadPublicKey: vi.fn(),
	getPublicKey: vi.fn((_token: string, userId: string) => {
		if (userId === "alice:test" && keyStore.alice !== null) {
			return { publicKey: keyStore.alice.publicKey, keyVersion: "v" };
		}
		if (userId === "bob:test" && keyStore.bob !== null) {
			return { publicKey: keyStore.bob.publicKey, keyVersion: "v" };
		}
		return { publicKey: "", keyVersion: "" };
	}),
	getKeyBackup: vi.fn(() => {
		throw new Error("http 404: no key backup");
	}),
	getSessions: vi.fn(() =>
		Promise.resolve({
			currentSessionId: "s1",
			sessions: [{ id: "s1", current: true }],
		}),
	),
	setKeyBackup: vi.fn(),
	deleteKeyBackup: vi.fn(),
}));

vi.mock("../sync/syncEngine.ts", () => ({
	scheduleSync: vi.fn(),
}));

vi.mock("./useAuth", () => ({
	useAuth: () => ({
		activeAccount: {
			user: { id: "alice:test", nick: "alice" },
			token: "tok",
			email: "alice@example.com",
			expiresAt: "2027-01-01T00:00:00Z",
		},
	}),
}));

const { useMessageSender } = await import("./useMessageSender.ts");

function decryptAsBob(msg: StoredMessage) {
	if (keyStore.bob === null) throw new Error("no bob key");

	return decryptMessage(msg, "bob:test", keyStore.bob);
}

function pendingFile(): PendingFile {
	return {
		id: "pf-1",
		file: new File(["file content"], "a.txt", { type: "text/plain" }),
		blobUrl: "blob:pending-1",
		originalName: "a.txt",
		size: 12,
		mimeType: "text/plain",
		fileType: "file",
	};
}

beforeEach(async () => {
	setActiveAccountKey("alice:test");
	confirmNewKey();
	// The sender's own device envelope is part of every message; use the
	// locally stored pair rather than an unrelated test key.
	keyStore.alice = await ensureAccountKeys("tok");
	keyStore.bob = await generateKeyPair();

	await chatsRepo.upsert({
		id: "c1",
		type: "group",
		name: "g",
		ownerId: "alice:test",
		members: [
			{ id: "alice:test", nick: "alice" },
			{ id: "bob:test", nick: "bob" },
		],
		createdAt: "2026-01-01T00:00:00Z",
	});
});

describe("useMessageSender", () => {
	it("sends an encrypted message with location", async () => {
		const { result } = renderHook(() => useMessageSender({ token: "tok" }));

		await result.current.sendMessage({
			chatId: "c1",
			text: "hello",
			location: { lat: 10, lng: 20 },
		});

		const stored = await messagesRepo.getByChat("c1");
		expect(stored).toHaveLength(1);
		expect(stored[0].encrypted).toBe(true);
		expect(stored[0].text).not.toContain("hello");

		const out = await decryptAsBob(stored[0]);
		expect(out.text).toBe("hello");
		expect(out.location).toEqual({ lat: 10, lng: 20 });

		const ops = await outboxRepo.list();
		expect(ops).toHaveLength(1);
		expect(ops[0].kind).toBe("send");
	});

	it("encrypts attached files and stages blobs for upload", async () => {
		const { result } = renderHook(() => useMessageSender({ token: "tok" }));

		await result.current.sendMessage({
			chatId: "c1",
			text: "with file",
			pendingFiles: [pendingFile()],
		});

		const stored = await messagesRepo.getByChat("c1");
		expect(stored).toHaveLength(1);
		expect(stored[0].files).toHaveLength(1);

		const out = await decryptAsBob(stored[0]);
		expect(out.text).toBe("with file");
		expect(Object.keys(out.fileKeys ?? {})).toHaveLength(1);

		const [sendOp] = await outboxRepo.list();
		if (sendOp.kind !== "send") throw new Error("expected a send op");
		expect(sendOp.pendingFileClientIds).toHaveLength(1);

		const staged = await pendingBlobsRepo.get(sendOp.pendingFileClientIds[0]);
		expect(staged?.encrypted).toBe(true);
	});

	it("caches the sent plaintext by hash so the row swap does not reload it", async () => {
		const { result } = renderHook(() => useMessageSender({ token: "tok" }));

		await result.current.sendMessage({
			chatId: "c1",
			text: "with file",
			pendingFiles: [pendingFile()],
		});

		const [stored] = await messagesRepo.getByChat("c1");
		const hash = stored.files?.[0]?.hash;
		if (hash === undefined) throw new Error("stored file has no hash");
		const out = await decryptAsBob(stored);
		const fileKey = out.fileKeys?.[hash];
		if (fileKey === undefined) throw new Error("no file key for the hash");

		// The bubble renders the optimistic row from the local blob, then the
		// server copy of the same bytes arrives under another URL. Without a
		// hash-keyed entry the attachment downloads a second time.
		const cached = await decryptedFilesRepo.get(
			decryptedHashCacheKey(hash, fileKey),
		);
		expect(cached).toBeDefined();
		const text = new TextDecoder().decode(cached?.bytes);
		expect(text).toBe("file content");
	});

	it("sends a public channel post as plaintext with unencrypted attachments", async () => {
		await chatsRepo.upsert({
			id: "pub-chan",
			type: "channel",
			name: "Public channel",
			ownerId: "alice:test",
			encryptionMode: "server",
			username: "public_channel",
			members: [
				{ id: "alice:test", nick: "alice", role: "owner" },
				{ id: "bob:test", nick: "bob", role: "subscriber" },
			],
			createdAt: "2026-01-01T00:00:00Z",
		});
		const { result } = renderHook(() => useMessageSender({ token: "tok" }));

		await result.current.sendMessage({
			chatId: "pub-chan",
			text: "public hello",
			pendingFiles: [pendingFile()],
		});

		const stored = await messagesRepo.getByChat("pub-chan");
		expect(stored).toHaveLength(1);
		expect(stored[0].encrypted).toBe(false);
		expect(stored[0].text).toBe("public hello");
		expect(stored[0].encryptedPayload).toBeUndefined();
		expect(stored[0].files).toHaveLength(1);

		const [sendOp] = await outboxRepo.list();
		if (sendOp.kind !== "send") throw new Error("expected a send op");
		expect(sendOp.encrypted).toBe(false);
		expect(sendOp.encryptedPayload).toBeUndefined();
		const staged = await pendingBlobsRepo.get(sendOp.pendingFileClientIds[0]);
		expect(staged?.encrypted).toBe(false);
	});

	it("edits a public channel post as plaintext", async () => {
		await chatsRepo.upsert({
			id: "pub-chan-edit",
			type: "channel",
			name: "Public channel",
			ownerId: "alice:test",
			encryptionMode: "server",
			members: [
				{ id: "alice:test", nick: "alice", role: "owner" },
				{ id: "bob:test", nick: "bob", role: "subscriber" },
			],
			createdAt: "2026-01-01T00:00:00Z",
		});
		const { result } = renderHook(() => useMessageSender({ token: "tok" }));

		await result.current.sendMessage({
			chatId: "pub-chan-edit",
			text: "first",
		});
		const [first] = await messagesRepo.getByChat("pub-chan-edit");
		await result.current.editMessage({
			chatId: "pub-chan-edit",
			messageId: first.id,
			text: "edited public",
		});

		const [stored] = await messagesRepo.getByChat("pub-chan-edit");
		expect(stored.encrypted).toBe(false);
		expect(stored.text).toBe("edited public");
		const ops = await outboxRepo.list();
		const edit = ops.find((op) => op.kind === "edit");
		if (edit?.kind !== "edit") throw new Error("expected an edit op");
		expect(edit.encrypted).toBe(false);
	});

	it("edits a sent message", async () => {
		const { result } = renderHook(() => useMessageSender({ token: "tok" }));

		await result.current.sendMessage({ chatId: "c1", text: "v1" });
		const [first] = await messagesRepo.getByChat("c1");

		await result.current.editMessage({
			chatId: "c1",
			messageId: first.id,
			text: "v2",
		});

		const stored = await messagesRepo.getByChat("c1");
		expect(stored).toHaveLength(1);
		const out = await decryptAsBob(stored[0]);
		expect(out.text).toBe("v2");
		expect(stored[0].editedAt).toBeTruthy();

		const ops = await outboxRepo.list();
		expect(ops.map((o) => o.kind)).toContain("edit");
	});

	it("edits a message that started a thread (parent lives in the main feed)", async () => {
		// The bubble passes the thread it links to, not the store the row lives
		// in: an edit used to look only in the thread store and silently fail.
		const { result } = renderHook(() => useMessageSender({ token: "tok" }));

		await result.current.sendMessage({ chatId: "c1", text: "parent v1" });
		const [parent] = await messagesRepo.getByChat("c1");

		const ok = await result.current.editMessage({
			chatId: "c1",
			messageId: parent.id,
			text: "parent v2",
			threadId: "th-of-parent",
		});

		expect(ok).toBe(true);
		const [stored] = await messagesRepo.getByChat("c1");
		expect((await decryptAsBob(stored)).text).toBe("parent v2");
		const ops = await outboxRepo.list();
		// The edit must be addressed to the chat, not to the link thread.
		const edit = ops.find((o) => o.kind === "edit");
		expect(edit).toBeDefined();
		expect(edit?.kind === "edit" ? edit.threadId : "x").toBeUndefined();
	});

	it("edits a message inside a thread", async () => {
		const { result } = renderHook(() => useMessageSender({ token: "tok" }));

		await result.current.sendMessage({
			chatId: "c1",
			text: "reply v1",
			threadId: "t1",
		});
		const [reply] = await threadMessagesRepo.getByThread("t1");

		const ok = await result.current.editMessage({
			chatId: "c1",
			messageId: reply.id,
			text: "reply v2",
			threadId: "t1",
		});

		expect(ok).toBe(true);
		const [stored] = await threadMessagesRepo.getByThread("t1");
		expect((await decryptAsBob(stored)).text).toBe("reply v2");
		const ops = await outboxRepo.list();
		const edit = ops.find((o) => o.kind === "edit");
		expect(edit?.kind === "edit" ? edit.threadId : undefined).toBe("t1");
	});

	it("deletes a delivered message whose edit failed with a server delete", async () => {
		const { result } = renderHook(() => useMessageSender({ token: "tok" }));

		await result.current.sendMessage({ chatId: "c1", text: "delivered" });
		const [message] = await messagesRepo.getByChat("c1");
		// The send op is gone: the message reached the server (processOutbox
		// removes it on success). Only a failed edit is left in the queue.
		for (const op of await outboxRepo.list()) {
			await outboxRepo.remove(op.opId);
		}
		// Simulate an edit that was terminally rejected: the row is still on the
		// server, so deletion must go through the server, not just locally.
		await outboxRepo.enqueue({
			kind: "edit",
			opId: "failed-edit",
			chatId: "c1",
			messageId: message.id,
			text: "edited",
			pendingFileClientIds: [],
			keptFileIds: [],
			filesToRemove: [],
			clientEditedAt: "2026-08-30T10:00:00.000Z",
			createdAt: "2026-08-30T10:00:00.000Z",
			attempts: 1,
			status: "failed",
		});
		await messagesRepo.markStatus("c1", message.id, "failed");

		await result.current.deleteMessage("c1", message.id);

		const ops = await outboxRepo.list();
		expect(
			ops.some((o) => o.kind === "delete" && o.messageId === message.id),
		).toBe(true);
		expect(ops.some((o) => o.kind === "edit")).toBe(false);
		const stored = await messagesRepo.getById("c1", message.id);
		expect(stored?.status).toBe("deleted");
	});

	it("cancels a queued send instead of delivering and deleting it", async () => {
		const { result } = renderHook(() => useMessageSender({ token: "tok" }));

		await result.current.sendMessage({ chatId: "c1", text: "bye" });
		const [first] = await messagesRepo.getByChat("c1");

		await result.current.deleteMessage("c1", first.id);

		expect(await messagesRepo.getById("c1", first.id)).toBeUndefined();
		expect(await outboxRepo.list()).toHaveLength(0);
	});

	it("retries a failed send", async () => {
		const { result } = renderHook(() => useMessageSender({ token: "tok" }));

		await result.current.sendMessage({ chatId: "c1", text: "x" });
		const [first] = await messagesRepo.getByChat("c1");
		const [op] = await outboxRepo.list();
		await outboxRepo.update({ ...op, status: "failed", attempts: 3 });
		await messagesRepo.markStatus("c1", first.id, "failed");

		await result.current.retryMessage("c1", first.id);

		const stored = await messagesRepo.getById("c1", first.id);
		expect(stored?.status).toBe("queued");
		const [retried] = await outboxRepo.list();
		expect(retried.attempts).toBe(0);
		expect(retried.status).toBeUndefined();
	});

	it("deletes a failed message outright", async () => {
		const { result } = renderHook(() => useMessageSender({ token: "tok" }));

		await result.current.sendMessage({
			chatId: "c1",
			text: "oops",
			pendingFiles: [pendingFile()],
		});
		const [first] = await messagesRepo.getByChat("c1");
		const [op] = await outboxRepo.list();
		await outboxRepo.update({ ...op, status: "failed", attempts: 1 });
		await messagesRepo.markStatus("c1", first.id, "failed");
		const [blobId] = op.kind === "send" ? op.pendingFileClientIds : [];
		expect(await pendingBlobsRepo.get(blobId)).not.toBeUndefined();

		await result.current.deleteMessage("c1", first.id);

		expect(await messagesRepo.getByChat("c1")).toEqual([]);
		expect(await outboxRepo.list()).toEqual([]);
		expect(await pendingBlobsRepo.get(blobId)).toBeUndefined();
	});

	it("cancels a queued send and drops its blobs", async () => {
		const { result } = renderHook(() => useMessageSender({ token: "tok" }));

		await result.current.sendMessage({
			chatId: "c1",
			text: "oops",
			pendingFiles: [pendingFile()],
		});
		const [first] = await messagesRepo.getByChat("c1");
		const [sendOp] = await outboxRepo.list();
		if (sendOp.kind !== "send") throw new Error("expected a send op");
		const [blobId] = sendOp.pendingFileClientIds;
		expect(await pendingBlobsRepo.get(blobId)).not.toBeUndefined();

		await result.current.cancelSendMessage("c1", first.id);

		expect(await messagesRepo.getByChat("c1")).toEqual([]);
		expect(await outboxRepo.list()).toEqual([]);
		expect(await pendingBlobsRepo.get(blobId)).toBeUndefined();
	});

	it("keeps the old files' keys when editing without new files", async () => {
		// Seed the local key pair with alice's test key so the edit path can
		// decrypt the current message and recover its file keys.
		if (keyStore.alice === null) throw new Error("no alice key");
		await clearLocalKeys();
		await metaRepo.setNoNotify("e2ee.publicKey", keyStore.alice.publicKey);
		await metaRepo.setNoNotify("e2ee.privateKey", keyStore.alice.privateKey);
		await chatsRepo.upsert({
			id: "c-kept",
			type: "group",
			name: "kept",
			ownerId: "alice:test",
			members: [
				{ id: "alice:test", nick: "alice" },
				{ id: "bob:test", nick: "bob" },
			],
			createdAt: "2026-01-01T00:00:00Z",
		});
		const { result } = renderHook(() => useMessageSender({ token: "tok" }));

		await result.current.sendMessage({
			chatId: "c-kept",
			text: "with file",
			pendingFiles: [pendingFile()],
		});
		const [first] = await messagesRepo.getByChat("c-kept");

		await result.current.editMessage({
			chatId: "c-kept",
			messageId: first.id,
			text: "edited, same file",
		});

		const [stored] = await messagesRepo.getByChat("c-kept");
		const out = await decryptAsBob(stored);
		expect(out.text).toBe("edited, same file");
		// Without merging the kept files' keys this is empty and the
		// receiver can no longer decrypt the attachment.
		expect(Object.keys(out.fileKeys ?? {})).toHaveLength(1);
	});

	it("passes clearLocation through to the outbox edit op", async () => {
		await chatsRepo.upsert({
			id: "c-clearloc",
			type: "group",
			name: "clearloc",
			ownerId: "alice:test",
			members: [
				{ id: "alice:test", nick: "alice" },
				{ id: "bob:test", nick: "bob" },
			],
			createdAt: "2026-01-01T00:00:00Z",
		});
		const { result } = renderHook(() => useMessageSender({ token: "tok" }));

		await result.current.sendMessage({
			chatId: "c-clearloc",
			text: "here",
			location: { lat: 10, lng: 20 },
		});
		const [first] = await messagesRepo.getByChat("c-clearloc");

		await result.current.editMessage({
			chatId: "c-clearloc",
			messageId: first.id,
			text: "no longer here",
			clearLocation: true,
		});

		const ops = await outboxRepo.list();
		const edit = ops.find((o) => o.kind === "edit" && o.messageId === first.id);
		if (edit?.kind !== "edit") throw new Error("expected an edit op");
		expect(edit.clearLocation).toBe(true);
	});

	it("drops staged blobs when encryption is skipped", async () => {
		await chatsRepo.upsert({
			id: "c-nokey",
			type: "group",
			name: "nokey",
			ownerId: "alice:test",
			members: [
				{ id: "alice:test", nick: "alice" },
				{ id: "carol:test", nick: "carol" },
			],
			createdAt: "2026-01-01T00:00:00Z",
		});
		const db = await getDB();
		const blobsBefore = await db.getAll("pendingBlobs");
		const { result } = renderHook(() => useMessageSender({ token: "tok" }));

		// carol has no key: encryptForChat returns null after staging the
		// attachment blob.
		const ok = await result.current.sendMessage({
			chatId: "c-nokey",
			text: "will not send",
			pendingFiles: [pendingFile()],
		});

		expect(ok).toBe(false);
		expect(await messagesRepo.getByChat("c-nokey")).toEqual([]);
		// No orphan blobs left behind.
		expect(await db.getAll("pendingBlobs")).toHaveLength(blobsBefore.length);
	});

	it("leaves nothing behind when the atomic send commit fails", async () => {
		// Fault injection at the outbox store: the row and the staged blob
		// are already put when the op write throws, so the transaction must
		// abort and the error must reach the caller (toast path), never a
		// half-send.
		const enqueueSpy = vi
			.spyOn(outboxRepo, "enqueueInTx")
			.mockRejectedValueOnce(new Error("commit failed"));
		try {
			const { result } = renderHook(() => useMessageSender({ token: "tok" }));

			await expect(
				result.current.sendMessage({ chatId: "c1", text: "lost?" }),
			).rejects.toThrow("commit failed");

			expect(await messagesRepo.getByChat("c1")).toEqual([]);
			expect(await outboxRepo.list()).toEqual([]);
			const db = await getDB();
			expect(await db.getAll("pendingBlobs")).toEqual([]);
		} finally {
			enqueueSpy.mockRestore();
		}
	});

	it("leaves the delivered row untouched when the atomic edit commit fails", async () => {
		const { result } = renderHook(() => useMessageSender({ token: "tok" }));

		await result.current.sendMessage({ chatId: "c1", text: "v1" });
		const [first] = await messagesRepo.getByChat("c1");
		// The send reached the server: only the row stays, the op is gone.
		for (const op of await outboxRepo.list()) {
			await outboxRepo.remove(op.opId);
		}

		const upsertSpy = vi
			.spyOn(messagesRepo, "upsertInTx")
			.mockRejectedValueOnce(new Error("commit failed"));
		try {
			await expect(
				result.current.editMessage({
					chatId: "c1",
					messageId: first.id,
					text: "v2",
				}),
			).rejects.toThrow("commit failed");

			const stored = await messagesRepo.getById("c1", first.id);
			expect(stored?.text).toBe(first.text);
			expect(stored?.editedAt).toBeUndefined();
			expect(await outboxRepo.list()).toEqual([]);
		} finally {
			upsertSpy.mockRestore();
		}
	});
});

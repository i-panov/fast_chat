/* eslint-disable max-lines -- covers encryption, file staging and key flows */
import sodium from "libsodium-wrappers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chatsRepo } from "../db/chatsRepo.ts";
import { setActiveAccountKey } from "../db/init.ts";
import type { Message } from "../types/api.ts";
import { encodeServerBackup, encryptBackupData } from "./backup.ts";
import { type EncryptResult, encryptForChat } from "./chat-encrypt.ts";
import {
	decodeBase64,
	generateIdentityKeyPair,
	generateKeyPair,
	type KeyPair,
} from "./crypto.ts";
import {
	decryptFileStream,
	encryptFileStream,
	generateFileKey,
} from "./file-crypto.ts";
import {
	confirmNewKey,
	ensureAccountKeys,
	RecoveryRequiredError,
} from "./keys.ts";
import { decryptMessage } from "./message.ts";

const MIXED_MODE_ERROR = /both encrypted and plaintext/;
const CONFLICTING_MAP_ERROR = /conflicting encrypted and plaintext/;

// Mutable holder for the keys generated per test. vi.mock factories are
// hoisted, so plain top-level variables cannot be referenced there —
// vi.hoisted is the supported indirection.
const keyStore = vi.hoisted(() => ({
	alice: null as KeyPair | null,
	bob: null as KeyPair | null,
	carol: null as KeyPair | null,
}));

// The api module is mocked so encryption runs without a network: recipient
// public keys resolve to the per-test key pairs, and the key-backup lookup
// reports "no backup" so ensureAccountKeys generates fresh local keys.
vi.mock("@fastchat/shared/api", () => ({
	uploadPublicKey: vi.fn(),
	getChatInfo: vi.fn(() => Promise.reject(new Error("offline"))),
	getPublicKey: vi.fn((_token: string, userId: string) => {
		if (userId === "alice:test" && keyStore.alice !== null) {
			return { publicKey: keyStore.alice.publicKey, keyVersion: "v" };
		}
		if (userId === "bob:test" && keyStore.bob !== null) {
			return { publicKey: keyStore.bob.publicKey, keyVersion: "v" };
		}
		if (userId === "carol:test" && keyStore.carol !== null) {
			return { publicKey: keyStore.carol.publicKey, keyVersion: "v" };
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

function toMessage(id: string, encrypted: EncryptResult): Message {
	return {
		id,
		chatId: "chat-v2",
		fromId: "alice:test",
		fromNick: "alice",
		text: encrypted.ciphertext,
		encrypted: true,
		encryptedPayload: JSON.stringify({
			v: encrypted.version,
			nonce: encrypted.nonce,
			senderKey: encrypted.senderKey,
			identityKey: encrypted.identityKey,
			identitySig: encrypted.identitySig,
			envelopes: encrypted.envelopes,
		}),
		createdAt: "2026-01-01T00:00:00Z",
	};
}

describe("encryptForChat → decryptMessage roundtrip (v2 content format)", () => {
	beforeEach(async () => {
		setActiveAccountKey("alice:test");
		confirmNewKey();
		// Use the key ensureAccountKeys actually stores locally; the sender's
		// own device envelope must be part of every encrypted message.
		keyStore.alice = await ensureAccountKeys("token");
		keyStore.bob = await generateKeyPair();

		await chatsRepo.upsert({
			id: "chat-v2",
			type: "group",
			name: "v2",
			ownerId: "alice:test",
			members: [
				{ id: "alice:test", nick: "alice" },
				{ id: "bob:test", nick: "bob" },
			],
			createdAt: "2026-01-01T00:00:00Z",
		});
	});

	it("seals to a member the server knows but the local list does not", async () => {
		// The local chat snapshot can lag behind the server (a member just
		// added by another device): sealing only to the cached list makes the
		// message unreadable for them.
		keyStore.carol = await generateKeyPair();
		const { getChatInfo } = await import("@fastchat/shared/api");
		vi.mocked(getChatInfo).mockResolvedValue({
			chat: {
				id: "chat-v2",
				type: "group",
				name: "v2",
				ownerId: "alice:test",
				members: [
					{ id: "alice:test", nick: "alice" },
					{ id: "bob:test", nick: "bob" },
					{ id: "carol:test", nick: "carol" },
				],
				createdAt: "2026-01-01T00:00:00Z",
			},
		});

		const encrypted = await encryptForChat(
			"token",
			"chat-v2",
			{ text: "for carol too" },
			{},
			undefined,
			{ messageId: "m-carol", fromId: "alice:test" },
		);
		if (encrypted === null) throw new Error("encryptForChat returned null");

		const out = await decryptMessage(
			toMessage("m-carol", encrypted),
			"carol:test",
			keyStore.carol,
		);
		expect(out.text).toBe("for carol too");
	});

	it("round-trips text + location + file keys to another recipient", async () => {
		const fileKey = await generateFileKey();
		const fileKeys = { "hash-1": fileKey };

		const encrypted = await encryptForChat(
			"token",
			"chat-v2",
			{ text: "hello v2", location: { lat: 10, lng: 20 } },
			fileKeys,
			undefined,
			{ messageId: "m-v2", fromId: "alice:test" },
		);

		if (encrypted === null) throw new Error("encryptForChat returned null");
		expect(encrypted.ciphertext).not.toContain("hello v2");

		const out = await decryptMessage(
			toMessage("m-v2", encrypted),
			"bob:test",
			keyStore.bob,
		);

		expect(out.text).toBe("hello v2");
		expect(out.location).toEqual({ lat: 10, lng: 20 });
		expect(out.fileKeys).toEqual(fileKeys);
	});

	it("never exposes file keys outside the ciphertext", async () => {
		// M2: fileKeys must travel ONLY inside the encrypted envelope. If
		// key material ever appears next to fileHashes in a server-visible
		// field, the server (or anyone with DB access) can decrypt the files.
		const fileKey = await generateFileKey();
		const fileKeys = { "hash-1": fileKey };

		const encrypted = await encryptForChat(
			"token",
			"chat-v2",
			{ text: "secret with file" },
			fileKeys,
			undefined,
			{ messageId: "m-v2-noleak", fromId: "alice:test" },
		);
		if (encrypted === null) throw new Error("encryptForChat returned null");

		// Serialize EXACTLY as the message goes on the wire: sendMessage
		// posts { id, text, fileHashes, encrypted, encryptedPayload } where
		// text carries the ciphertext and encryptedPayload the JSON envelope.
		// Anchors: wire shape = api.ts SendMessageParams/sendMessage, posted
		// by sync/outboxProcessor.ts, enqueued by hooks/useMessageSender.ts.
		const payload = JSON.stringify({
			v: encrypted.version,
			nonce: encrypted.nonce,
			senderKey: encrypted.senderKey,
			identityKey: encrypted.identityKey,
			identitySig: encrypted.identitySig,
			identityChain: encrypted.identityChain,
			envelopes: encrypted.envelopes,
		});
		const wireBody = JSON.stringify({
			id: "m-v2-noleak",
			text: encrypted.ciphertext,
			fileHashes: Object.keys(fileKeys),
			encrypted: true,
			encryptedPayload: payload,
		});

		// Cut the ciphertext out: everything left is server-visible.
		expect(wireBody).toContain(encrypted.ciphertext);
		const outside = wireBody.split(encrypted.ciphertext).join("");

		// Sanity: open fields really travel outside (the test is not
		// vacuous — the inspected body does carry server-visible data).
		expect(outside).toContain("hash-1");

		// Every reasonable encoding of the key material must be absent
		// outside the ciphertext: stored form, all base64 variants, hex.
		const variants = [
			sodium.base64_variants.ORIGINAL,
			sodium.base64_variants.ORIGINAL_NO_PADDING,
			sodium.base64_variants.URLSAFE,
			sodium.base64_variants.URLSAFE_NO_PADDING,
		];
		const candidates: string[] = [];
		for (const fk of Object.values(fileKeys)) {
			candidates.push(fk.key, fk.nonce);
			for (const field of [fk.key, fk.nonce]) {
				const raw = decodeBase64(field);
				for (const variant of variants) {
					candidates.push(sodium.to_base64(raw, variant));
				}
				const hex = sodium.to_hex(raw);
				candidates.push(hex, hex.toUpperCase());
			}
		}
		for (const candidate of new Set(candidates)) {
			expect(outside).not.toContain(candidate);
		}

		// The keys must still round-trip to the recipient (the pin does not
		// break decryption).
		const out = await decryptMessage(
			toMessage("m-v2-noleak", encrypted),
			"bob:test",
			keyStore.bob,
		);
		expect(out.fileKeys).toEqual(fileKeys);
	});

	it("decrypts a file with the key recovered from the message", async () => {
		const original = new Blob(["v2 file content"], { type: "text/plain" });
		const fileKey = await generateFileKey();
		const ciphertext = await encryptFileStream(original, fileKey);

		const encrypted = await encryptForChat(
			"token",
			"chat-v2",
			{ text: "with file" },
			{ "plaintext-hash": fileKey },
			undefined,
			{ messageId: "m-v2-file", fromId: "alice:test" },
		);
		if (encrypted === null) throw new Error("encryptForChat returned null");

		const out = await decryptMessage(
			toMessage("m-v2-file", encrypted),
			"bob:test",
			keyStore.bob,
		);

		expect(out.text).toBe("with file");
		const lookedUp = out.fileKeys?.["plaintext-hash"];
		expect(lookedUp).toEqual(fileKey);

		const plain = await decryptFileStream(
			ciphertext,
			lookedUp ?? { nonce: "", key: "" },
		);
		expect(new TextDecoder().decode(plain)).toBe("v2 file content");
	});

	it("keeps an encrypted photo visible after the roundtrip", async () => {
		// Regression: the encrypted branch of prepareFiles used to drop
		// fileMeta, so decryptMessage could not authenticate the server's
		// file row and a photo-only message rendered as an empty bubble.
		const { prepareFiles, buildFileMaps } = await import("./chat-encrypt.ts");
		const photo = new File(
			[new Uint8Array([0xff, 0xd8, 0xff, 0xe0])],
			"cat.jpg",
			{
				type: "image/jpeg",
			},
		);
		const pending = {
			id: "p1",
			file: photo,
			blobUrl: "blob:cat",
			originalName: "cat.jpg",
			size: photo.size,
			mimeType: photo.type,
			fileType: "photo",
		} as const;

		const prepared = await prepareFiles([{ ...pending }], "token");
		const { fileKeys, fileMeta, uploadClientIds } = buildFileMaps(prepared);

		expect(uploadClientIds).toHaveLength(1);
		const hash = prepared[0]?.plaintextHash;
		if (hash === undefined) throw new Error("no plaintext hash");
		expect(fileMeta[hash]).toEqual({
			mimeType: "image/jpeg",
			name: "cat.jpg",
			size: photo.size,
		});

		const encrypted = await encryptForChat(
			"token",
			"chat-v2",
			{ text: "" },
			fileKeys,
			fileMeta,
			{ messageId: "m-v2-photo", fromId: "alice:test" },
		);
		if (encrypted === null) throw new Error("encryptForChat returned null");

		// What the server stores for an encrypted upload: the client hash and
		// a sniffed octet-stream type, because it only saw ciphertext.
		const stored = toMessage("m-v2-photo", encrypted);
		stored.files = [
			{
				id: "server-file-1",
				mimeType: "application/octet-stream",
				size: photo.size,
				originalName: "cat.jpg",
				fileType: "file",
				url: "https://srv/f/1",
				hash,
			},
			// A row the sender never authenticated inside the ciphertext. The
			// reader must drop it even though the message decrypts: the server
			// strips nothing, so showing it would let it attach any file.
			{
				id: "server-forged",
				mimeType: "text/html",
				size: 1,
				originalName: "evil.html",
				fileType: "file",
				url: "https://srv/f/2",
				hash: "b".repeat(64),
			},
		];

		const out = await decryptMessage(stored, "bob:test", keyStore.bob);

		expect(out.files?.map((file) => file.id)).toEqual(["server-file-1"]);
		expect(out.files?.[0]).toMatchObject({
			id: "server-file-1",
			mimeType: "image/jpeg",
			originalName: "cat.jpg",
			fileType: "photo",
			hash,
		});
		expect(out.fileKeys?.[hash]).toEqual(prepared[0]?.fileKey);
	});

	it("authenticates v2 content and rejects a moved message", async () => {
		const encrypted = await encryptForChat(
			"token",
			"chat-v2",
			{ text: "bound" },
			{},
			undefined,
			{
				messageId: "m-v2",
				fromId: "alice:test",
			},
		);
		if (encrypted === null) throw new Error("encryption failed");

		const msg = toMessage("m-v2", encrypted);
		const out = await decryptMessage(msg, "bob:test", keyStore.bob);
		expect(out.text).toBe("bound");

		// Moving the ciphertext into another chat changes the AAD: the
		// message must not decrypt as a valid message there.
		const moved = await decryptMessage(
			{ ...msg, chatId: "chat-other" },
			"bob:test",
			keyStore.bob,
		);
		expect(moved.undecryptable).toBe(true);

		// A server that swaps the sender key must also forge the identity
		// signature; a broken signature makes the message undecryptable.
		const payload = JSON.parse(msg.encryptedPayload ?? "{}") as {
			identitySig?: string;
		};
		payload.identitySig = "AAAA";
		const forged = await decryptMessage(
			{ ...msg, encryptedPayload: JSON.stringify(payload) },
			"bob:test",
			keyStore.bob,
		);
		expect(forged.undecryptable).toBe(true);
	});

	it("round-trips text-only content (no location, plaintext files)", async () => {
		const encrypted = await encryptForChat(
			"token",
			"chat-v2",
			{ text: "just text" },
			{},
			undefined,
			{ messageId: "m-v2-text", fromId: "alice:test" },
		);
		if (encrypted === null) throw new Error("encryptForChat returned null");

		const out = await decryptMessage(
			toMessage("m-v2-text", encrypted),
			"alice:test",
			keyStore.alice,
		);

		expect(out.text).toBe("just text");
		expect(out.location).toBeUndefined();
		expect(out.fileKeys).toEqual({});
	});

	it("returns null without a token or chat", async () => {
		await expect(
			encryptForChat(undefined, "chat-v2", { text: "x" }, {}),
		).resolves.toBeNull();
		await expect(
			encryptForChat("token", "missing-chat", { text: "x" }, {}),
		).resolves.toBeNull();
	});

	it("returns null for a memberless chat", async () => {
		await chatsRepo.upsert({
			id: "chat-empty",
			type: "group",
			name: "empty",
			ownerId: "alice:test",
			members: [],
			createdAt: "2026-01-01T00:00:00Z",
		});

		await expect(
			encryptForChat("token", "chat-empty", { text: "x" }, {}),
		).resolves.toBeNull();
	});

	it("returns null when a member has no key", async () => {
		await chatsRepo.upsert({
			id: "chat-missing",
			type: "group",
			name: "missing",
			ownerId: "alice:test",
			members: [
				{ id: "alice:test", nick: "alice" },
				{ id: "carol:test", nick: "carol" },
			],
			createdAt: "2026-01-01T00:00:00Z",
		});

		await expect(
			encryptForChat("token", "chat-missing", { text: "x" }, {}),
		).resolves.toBeNull();
	});

	it("returns null when no recipient keys exist at all", async () => {
		await chatsRepo.upsert({
			id: "chat-nokeys",
			type: "group",
			name: "nokeys",
			ownerId: "alice:test",
			members: [{ id: "carol:test", nick: "carol" }],
			createdAt: "2026-01-01T00:00:00Z",
		});

		await expect(
			encryptForChat("token", "chat-nokeys", { text: "x" }, {}),
		).resolves.toBeNull();
	});

	it("returns null when key lookup fails", async () => {
		const { getPublicKey } = await import("@fastchat/shared/api");
		keyStore.alice = null;
		keyStore.bob = null;
		vi.mocked(getPublicKey)
			.mockRejectedValueOnce(new Error("down"))
			.mockRejectedValueOnce(new Error("down"));

		await expect(
			encryptForChat("token", "chat-v2", { text: "x" }, {}),
		).resolves.toBeNull();
	});

	it("surfaces recovery when the device has no key but a backup exists", async () => {
		// Fresh scope: no local keys, so the server backup is consulted.
		setActiveAccountKey("scope-recovery:test");
		const { getKeyBackup } = await import("@fastchat/shared/api");
		const kp = await generateKeyPair();
		const identity = await generateIdentityKeyPair();
		vi.mocked(getKeyBackup).mockResolvedValueOnce({
			backup: encodeServerBackup({
				v: 4,
				password: await encryptBackupData("pw", {
					keyPair: kp,
					identityKeyPair: identity,
					keyVersion: 1,
				}),
			}),
		});

		await chatsRepo.upsert({
			id: "chat-v2",
			type: "group",
			name: "v2",
			ownerId: "scope-recovery:test",
			members: [
				{ id: "scope-recovery:test", nick: "me" },
				{ id: "bob:test", nick: "bob" },
			],
			createdAt: "2026-01-01T00:00:00Z",
		});
		await expect(
			encryptForChat("token", "chat-v2", { text: "x" }, {}),
		).rejects.toBeInstanceOf(RecoveryRequiredError);
	});
});

describe("prepareFiles", () => {
	it("stages one upload for duplicate attachment content", async () => {
		// Two identical attachments used to abort the whole batch. They now
		// share the first occurrence's key and upload.
		const { prepareFiles, buildFileMaps } = await import("./chat-encrypt.ts");
		const pending = (name: string) =>
			({
				id: name,
				file: new File(["same-bytes"], name, { type: "text/plain" }),
				blobUrl: `blob:${name}`,
				originalName: name,
				size: 10,
				mimeType: "text/plain",
				fileType: "file",
			}) as const;

		const prepared = await prepareFiles(
			[pending("a.txt"), pending("b.txt")],
			"tok",
		);

		expect(prepared).toHaveLength(2);
		expect(prepared[1].duplicate).toBe(true);
		expect(prepared[1].plaintextHash).toBe(prepared[0].plaintextHash);
		expect(prepared[1].fileKey).toBe(prepared[0].fileKey);
		expect(buildFileMaps(prepared).uploadClientIds).toHaveLength(1);
	});

	it("rejects plaintext and encrypted copies of the same bytes", async () => {
		const { prepareFiles, buildFileMaps } = await import("./chat-encrypt.ts");
		const file = new File(["same-bytes"], "a.txt", { type: "text/plain" });
		const pending = (encrypted: boolean) =>
			({
				id: encrypted ? "enc" : "plain",
				file,
				blobUrl: `blob:${encrypted ? "enc" : "plain"}`,
				originalName: encrypted ? "enc.txt" : "plain.txt",
				size: file.size,
				mimeType: file.type,
				fileType: "file",
				encrypted,
			}) as const;

		for (const order of [
			[false, true],
			[true, false],
		] as const) {
			await expect(
				prepareFiles(
					order.map((encrypted) => pending(encrypted)),
					"token",
				),
			).rejects.toThrow(MIXED_MODE_ERROR);
		}
		// The hash-keyed content format cannot carry two modes for one hash;
		// buildFileMaps refuses to alias the key and metadata silently.
		expect(() =>
			buildFileMaps([
				{
					clientId: "plain",
					plaintextHash: "same-hash",
					fileMeta: { mimeType: "text/plain", name: "plain.txt", size: 10 },
				},
				{
					clientId: "enc",
					plaintextHash: "same-hash",
					fileKey: { nonce: "n", key: "k" },
					fileMeta: { mimeType: "text/plain", name: "enc.txt", size: 10 },
				},
			]),
		).toThrow(CONFLICTING_MAP_ERROR);
	});
});

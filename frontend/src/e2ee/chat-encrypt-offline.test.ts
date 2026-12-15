import { beforeEach, describe, expect, it, vi } from "vitest";
import { chatsRepo } from "../db/chatsRepo.ts";
import { setActiveAccountKey } from "../db/init.ts";
import { encryptForChat } from "./chat-encrypt.ts";
import type { KeyPair } from "./crypto.ts";
import { confirmNewKey, ensureAccountKeys } from "./keys.ts";

const keyStore = vi.hoisted(() => ({
	alice: null as KeyPair | null,
}));

vi.mock("../../../packages/shared/src/api/index.ts", () => ({
	uploadPublicKey: vi.fn(),
	getChatInfo: vi.fn(() => Promise.reject(new Error("offline"))),
	fileExistsByHash: vi.fn(() => Promise.reject(new Error("offline"))),
	getPublicKey: vi.fn((_token: string, userId: string) => {
		if (userId === "alice:test" && keyStore.alice !== null) {
			return { publicKey: keyStore.alice.publicKey, keyVersion: "v" };
		}
		return { publicKey: "", keyVersion: "" };
	}),
	getKeyBackup: vi.fn(() => {
		throw new Error("http 404: no key backup");
	}),
}));

describe("encryptForChat offline", () => {
	beforeEach(async () => {
		setActiveAccountKey("alice:test");
		confirmNewKey();
		keyStore.alice = await ensureAccountKeys("token");

		await chatsRepo.upsert({
			id: "chat-offline-nokey",
			type: "group",
			name: "offline",
			ownerId: "alice:test",
			members: [
				{ id: "alice:test", nick: "alice" },
				{ id: "carol:test", nick: "carol" },
			],
			createdAt: "2026-01-01T00:00:00Z",
		});
	});

	it("tells offline apart when a member has no key", async () => {
		// Carol never uploaded a key and the device is offline: the sender
		// cannot fetch it. The toast must say so instead of reading like key
		// corruption, and the composer keeps the text for a retry.
		const seen: string[] = [];
		const onNote = (event: Event) => {
			seen.push((event as CustomEvent<{ message: string }>).detail.message);
		};
		window.addEventListener("app:notification", onNote);
		const online = Object.getOwnPropertyDescriptor(window.navigator, "onLine");
		Object.defineProperty(window.navigator, "onLine", {
			value: false,
			configurable: true,
		});
		try {
			await expect(
				encryptForChat(
					"token",
					"chat-offline-nokey",
					{ text: "x" },
					{},
					undefined,
					{ messageId: "m-offline", fromId: "alice:test" },
				),
			).resolves.toBeNull();
		} finally {
			if (online !== undefined) {
				Object.defineProperty(window.navigator, "onLine", online);
			}
			window.removeEventListener("app:notification", onNote);
		}

		const { default: i18n } = await import("../i18n.ts");
		expect(seen).toContain(
			i18n.t("error.encryptionKeyMissingOfflineMembers", {
				members: "@carol",
			}),
		);
	});

	it("stages the plaintext blob when the offline hash check fails", async () => {
		// Unencrypted + hash check unreachable: prepareFilePayloads must fall
		// through to the upload path (not throw), staging the plaintext blob.
		const { prepareFilePayloads } = await import("./chat-encrypt.ts");
		const file = new File(["offline-bytes"], "note.txt", {
			type: "text/plain",
		});
		const { prepared, blobs } = await prepareFilePayloads(
			[
				{
					id: "p1",
					file,
					blobUrl: "blob:offline",
					originalName: "note.txt",
					size: file.size,
					mimeType: "text/plain",
					fileType: "file",
					encrypted: false,
				},
			],
			"token",
		);
		expect(blobs).toHaveLength(1);
		expect(blobs[0].encrypted).toBe(false);
		expect(blobs[0].plaintextHash).toBeTruthy();
		expect(prepared).toHaveLength(1);
		expect(prepared[0].fileKey).toBeUndefined();
		expect(prepared[0].onServer).toBeFalsy();
	});
});

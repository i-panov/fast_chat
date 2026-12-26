import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CryptoPort } from "../ports/crypto.ts";
import { configureShared, resetShared } from "../runtime.ts";
import {
	readContactAliasCache,
	replaceContactAliasCache,
} from "../sync/contactAliasCache.ts";
import { applyDelta } from "../sync/deltaApplier.ts";
import { createInMemoryStorage } from "../testing/inMemoryStorage.ts";
import { encodeBase64Url } from "../utils/base64.ts";
import { utf8Encode } from "../utils/utf8.ts";
import {
	readCachedContactAliases,
	readCachedContactAliasesFor,
} from "./contactAliases.ts";

let storage: ReturnType<typeof createInMemoryStorage>;

beforeEach(() => {
	storage = createInMemoryStorage();
	storage.setActiveAccountKey("acct");
	const fakeCrypto = {
		init: () => Promise.resolve(),
		boxSeal: (plaintext: Uint8Array) => plaintext,
		boxSealOpen: (ciphertext: Uint8Array) => ciphertext,
	} as unknown as CryptoPort;
	configureShared({ storage, crypto: fakeCrypto });
});

afterEach(() => {
	resetShared();
});

describe("contact alias cache", () => {
	it("stores sealed blobs and replaces the map from a sync delta", async () => {
		await replaceContactAliasCache([
			{
				ownerId: "u1",
				contactId: "u2",
				ciphertext: "sealed-1",
				updatedAt: "2026-01-01T00:00:00Z",
			},
		]);
		expect(await readContactAliasCache()).toEqual({
			u2: { ciphertext: "sealed-1", updatedAt: "2026-01-01T00:00:00Z" },
		});

		await applyDelta({
			serverNow: "2026-01-02T00:00:00Z",
			chats: [],
			deletedChats: [],
			messages: [],
			deletedMessages: [],
			contactAliases: [
				{
					ownerId: "u1",
					contactId: "u3",
					ciphertext: "sealed-2",
					updatedAt: "2026-01-02T00:00:00Z",
				},
			],
		});
		expect(Object.keys(await readContactAliasCache())).toEqual(["u3"]);
		// Without a local master key the cache is opaque and does not crash.
		expect(await readCachedContactAliases()).toEqual({});
	});
});

describe("contact alias push lookup", () => {
	it("reads and decrypts aliases of a specific background account", async () => {
		await storage.meta.setNoNotifyFor("acct", "e2ee.publicKey", "AQ");
		await storage.meta.setNoNotifyFor("acct", "e2ee.privateKey", "AQ");
		await storage.meta.setNoNotifyFor("acct", "contactAliases", {
			u2: {
				ciphertext: encodeBase64Url(utf8Encode("Bestie")),
				updatedAt: "2026-01-01T00:00:00Z",
			},
		});
		storage.setActiveAccountKey("another");

		expect(await readCachedContactAliasesFor("acct")).toEqual({
			u2: "Bestie",
		});
		expect(await readCachedContactAliases()).toEqual({});
	});
});

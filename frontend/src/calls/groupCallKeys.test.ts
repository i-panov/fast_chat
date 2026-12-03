import { describe, expect, it } from "vitest";
import { generateKeyPair } from "../e2ee/crypto.ts";
import {
	generateGroupCallKey,
	nextGroupCallKeyVersion,
	openGroupCallKey,
	sealGroupCallKey,
	supportsEncodedTransforms,
} from "./groupCallKeys.ts";

async function owner(keyId: string) {
	const pair = await generateKeyPair();

	return { ...pair, keyId };
}

describe("groupCallKeys", () => {
	it("seals one envelope per device and opens its own", async () => {
		const alice = await owner("alice:test");
		const bob = await owner("bob:test");
		const key = await generateGroupCallKey();

		const envelopes = await sealGroupCallKey(
			key,
			[
				{ keyId: alice.keyId, publicKey: alice.publicKey, keyVersion: 1 },
				{ keyId: bob.keyId, publicKey: bob.publicKey, keyVersion: 1 },
			],
			alice,
		);

		expect(envelopes).toHaveLength(2);
		expect(await openGroupCallKey(envelopes, bob)).toEqual(key);
		expect(await openGroupCallKey(envelopes, alice)).toEqual(key);
	});

	it("returns null when the account has no envelope", async () => {
		const alice = await owner("alice:test");
		const carol = await owner("carol:test");
		const key = await generateGroupCallKey();

		const envelopes = await sealGroupCallKey(
			key,
			[{ keyId: alice.keyId, publicKey: alice.publicKey, keyVersion: 1 }],
			alice,
		);

		expect(await openGroupCallKey(envelopes, carol)).toBeNull();
	});

	it("returns null for a tampered envelope instead of a broken key", async () => {
		const alice = await owner("alice:test");
		const key = await generateGroupCallKey();
		const envelopes = await sealGroupCallKey(
			key,
			[{ keyId: alice.keyId, publicKey: alice.publicKey, keyVersion: 1 }],
			alice,
		);
		envelopes[0].box = "AAAA";

		expect(await openGroupCallKey(envelopes, alice)).toBeNull();
	});

	it("increments the version monotonically", () => {
		expect(nextGroupCallKeyVersion(undefined)).toBe(1);
		expect(nextGroupCallKeyVersion(1)).toBe(2);
		expect(nextGroupCallKeyVersion(7)).toBe(8);
	});

	it("reports the encoded-transform support flag", () => {
		expect(typeof supportsEncodedTransforms()).toBe("boolean");
	});
});

import { describe, expect, it } from "vitest";
import { generateIdentityKeyPair, generateKeyPair } from "../e2ee/crypto.ts";
import {
	generateGroupCallKey,
	nextGroupCallKeyVersion,
	openGroupCallKey,
	sealGroupCallKey,
	supportsEncodedTransforms,
} from "./groupCallKeys.ts";

const BINDING = "group-call:call-1:1";

async function owner(keyId: string) {
	const pair = await generateKeyPair();
	const identity = await generateIdentityKeyPair();

	return { ...pair, keyId, identity };
}

function recipients(...owners: Awaited<ReturnType<typeof owner>>[]) {
	return owners.map((account) => ({
		keyId: account.keyId,
		publicKey: account.publicKey,
		keyVersion: 1,
	}));
}

describe("groupCallKeys", () => {
	it("seals one envelope per device and opens its own", async () => {
		const alice = await owner("alice:test");
		const bob = await owner("bob:test");
		const members = [alice.keyId, bob.keyId];
		const key = await generateGroupCallKey();

		const envelopes = await sealGroupCallKey(
			key,
			recipients(alice, bob),
			alice,
			BINDING,
		);

		expect(envelopes).toHaveLength(2);
		expect(await openGroupCallKey(envelopes, bob, BINDING, members)).toEqual(
			key,
		);
		expect(await openGroupCallKey(envelopes, alice, BINDING, members)).toEqual(
			key,
		);
	});

	it("accepts keys from different publishers without a false swap", async () => {
		const alice = await owner("alice:test");
		const bob = await owner("bob:test");
		const members = [alice.keyId, bob.keyId];

		const first = await sealGroupCallKey(
			await generateGroupCallKey(),
			recipients(alice, bob),
			alice,
			BINDING,
		);
		expect(await openGroupCallKey(first, bob, BINDING, members)).not.toBeNull();

		const second = await sealGroupCallKey(
			await generateGroupCallKey(),
			recipients(alice, bob),
			bob,
			BINDING,
		);
		expect(
			await openGroupCallKey(second, alice, BINDING, members),
		).not.toBeNull();
	});

	it("returns null when the account has no envelope", async () => {
		const alice = await owner("alice:test");
		const carol = await owner("carol:test");
		const key = await generateGroupCallKey();

		const envelopes = await sealGroupCallKey(
			key,
			recipients(alice),
			alice,
			BINDING,
		);

		expect(
			await openGroupCallKey(envelopes, carol, BINDING, [
				alice.keyId,
				carol.keyId,
			]),
		).toBeNull();
	});

	it("returns null for a tampered envelope instead of a broken key", async () => {
		const alice = await owner("alice:test");
		const key = await generateGroupCallKey();
		const envelopes = await sealGroupCallKey(
			key,
			recipients(alice),
			alice,
			BINDING,
		);
		envelopes[0].box = "AAAA";

		expect(
			await openGroupCallKey(envelopes, alice, BINDING, [alice.keyId]),
		).toBeNull();
	});

	it("rejects a sender outside the chat membership", async () => {
		const alice = await owner("alice:test");
		const mallory = await owner("mallory:test");
		const key = await generateGroupCallKey();
		const envelopes = await sealGroupCallKey(
			key,
			recipients(alice),
			mallory,
			BINDING,
		);

		expect(
			await openGroupCallKey(envelopes, alice, BINDING, [alice.keyId]),
		).toBeNull();
	});

	it("rejects a swapped sender id because the signature covers it", async () => {
		const alice = await owner("alice:test");
		const bob = await owner("bob:test");
		const key = await generateGroupCallKey();
		const envelopes = await sealGroupCallKey(
			key,
			recipients(alice),
			bob,
			BINDING,
		);
		envelopes[0].senderId = alice.keyId;

		expect(
			await openGroupCallKey(envelopes, alice, BINDING, [
				alice.keyId,
				bob.keyId,
			]),
		).toBeNull();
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

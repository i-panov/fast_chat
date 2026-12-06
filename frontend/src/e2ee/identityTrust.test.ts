import { describe, expect, it, vi } from "vitest";
import { setActiveAccountKey } from "../db/init.ts";
import { metaRepo } from "../db/metaRepo.ts";
import { generateIdentityKeyPair, identityFingerprint } from "./crypto.ts";
import {
	subscribeIdentityTrust,
	trustSenderIdentity,
} from "./identityTrust.ts";

const PIN_KEY = "e2ee.identity.bob:test";
const TRUST_KEY = "e2ee.identityTrust.bob:test";

async function pin(scope: string): Promise<string> {
	const value = await metaRepo.getFor(scope, PIN_KEY);
	return typeof value === "string" ? value : "";
}

async function trusted(scope: string): Promise<string[]> {
	const value = await metaRepo.getFor(scope, TRUST_KEY);
	return Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];
}

const FINGERPRINT_RE = /^([0-9A-F]{4} ){7}[0-9A-F]{4}$/;

describe("trustSenderIdentity", () => {
	it("rejects empty arguments", async () => {
		await expect(trustSenderIdentity("", "bob:test", ["a"])).rejects.toThrow();
		await expect(
			trustSenderIdentity("alice:test", "", ["a"]),
		).rejects.toThrow();
		await expect(
			trustSenderIdentity("alice:test", "bob:test", []),
		).rejects.toThrow();
	});

	it("trusts every pending key and pins the newest", async () => {
		const scope = "alice-multi:test";
		setActiveAccountKey(scope);
		const first = await generateIdentityKeyPair();
		const second = await generateIdentityKeyPair();
		const third = await generateIdentityKeyPair();
		await trustSenderIdentity(scope, "bob:test", [first.publicKey]);
		await trustSenderIdentity(
			scope,
			"bob:test",
			[second.publicKey, third.publicKey],
			first.publicKey,
		);

		expect(await pin(scope)).toBe(third.publicKey);
		expect(await trusted(scope)).toEqual([
			first.publicKey,
			second.publicKey,
			third.publicKey,
		]);
	});

	it("does not roll the pin back to an already trusted key", async () => {
		const scope = "alice-no-rollback:test";
		setActiveAccountKey(scope);
		const first = await generateIdentityKeyPair();
		const second = await generateIdentityKeyPair();
		await trustSenderIdentity(scope, "bob:test", [first.publicKey]);
		await trustSenderIdentity(
			scope,
			"bob:test",
			[second.publicKey],
			first.publicKey,
		);
		expect(await pin(scope)).toBe(second.publicKey);

		// An older pending message sees the second key as its pin and offers the
		// first one; confirming it must only extend the trusted list.
		await trustSenderIdentity(
			scope,
			"bob:test",
			[first.publicKey],
			second.publicKey,
		);
		expect(await pin(scope)).toBe(second.publicKey);
	});
});

describe("identityFingerprint", () => {
	it("uses 128 bits grouped for manual comparison", async () => {
		const identity = await generateIdentityKeyPair();
		const fingerprint = await identityFingerprint(identity.publicKey);
		expect(fingerprint).toMatch(FINGERPRINT_RE);
	});
});

describe("subscribeIdentityTrust", () => {
	it("ignores other accounts and fires for the active one", () => {
		setActiveAccountKey("alice:test");
		const onTrust = vi.fn();
		const off = subscribeIdentityTrust(onTrust);

		window.dispatchEvent(
			new CustomEvent("e2ee:identity-trusted", {
				detail: { scope: "bob:test", fromId: "carol:test", tabId: "other" },
			}),
		);
		expect(onTrust).not.toHaveBeenCalled();

		window.dispatchEvent(
			new CustomEvent("e2ee:identity-trusted", {
				detail: { scope: "alice:test", fromId: "carol:test", tabId: "other" },
			}),
		);
		expect(onTrust).toHaveBeenCalledWith("carol:test");
		off();
	});
});

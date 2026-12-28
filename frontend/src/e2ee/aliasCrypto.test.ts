import {
	openContactAlias,
	sealContactAlias,
} from "@fastchat/shared/e2ee/aliasCrypto";
import { describe, expect, it } from "vitest";
import { generateKeyPair } from "./crypto.ts";

describe("contact alias encryption", () => {
	it("round-trips an authenticated alias and rejects tampering", async () => {
		const keys = await generateKeyPair();
		const sealed = await sealContactAlias("Bestie", keys);

		expect(sealed.startsWith("v2.")).toBe(true);
		expect(await openContactAlias(sealed, keys)).toBe("Bestie");

		const rest = sealed.slice(3);
		const dot = rest.indexOf(".");
		const nonce = rest.slice(0, dot);
		const body = rest.slice(dot + 1);
		const flipFirst = (value: string) =>
			`${value[0] === "A" ? "B" : "A"}${value.slice(1)}`;

		const tamperedBody = `v2.${nonce}.${flipFirst(body)}`;
		expect(tamperedBody).not.toBe(sealed);
		expect(await openContactAlias(tamperedBody, keys)).toBeNull();

		const tamperedNonce = `v2.${flipFirst(nonce)}.${body}`;
		expect(tamperedNonce).not.toBe(sealed);
		expect(await openContactAlias(tamperedNonce, keys)).toBeNull();
	});
});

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
		expect(await openContactAlias(`${sealed.slice(0, -2)}AA`, keys)).toBeNull();
	});
});

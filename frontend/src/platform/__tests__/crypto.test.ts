import { afterEach, describe, expect, it, vi } from "vitest";
import { webCrypto } from "../crypto.ts";

const UUID_V4_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("webCrypto.randomUUID", () => {
	it("builds an RFC 4122 v4 uuid from getRandomValues when randomUUID is absent", () => {
		vi.stubGlobal("crypto", {
			getRandomValues(bytes: Uint8Array) {
				bytes.set(Array.from({ length: 16 }, (_, i) => i));
				return bytes;
			},
		});

		const value = webCrypto.randomUUID();

		expect(value).toMatch(UUID_V4_RE);
		expect(value).toBe("00010203-0405-4607-8809-0a0b0c0d0e0f");
	});

	it("fails loudly instead of falling back to Math.random", () => {
		vi.stubGlobal("crypto", {});
		expect(() => webCrypto.randomUUID()).toThrow(
			"crypto.getRandomValues is unavailable",
		);
	});
});

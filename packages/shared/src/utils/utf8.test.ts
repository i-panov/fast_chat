import { describe, expect, it } from "vitest";
import { utf8Decode, utf8Encode } from "./utf8.ts";

describe("utf8", () => {
	it("encodes and decodes ASCII, Cyrillic and surrogate pairs", () => {
		const samples = [
			"",
			"hello",
			"Привет, мир",
			"😀 𝄞",
			"mixed Привет 😀 text",
		];
		for (const sample of samples) {
			expect(utf8Decode(utf8Encode(sample))).toBe(sample);
		}
	});

	it("matches known UTF-8 bytes", () => {
		expect(Array.from(utf8Encode("é"))).toEqual([0xc3, 0xa9]);
		expect(Array.from(utf8Encode("😀"))).toEqual([0xf0, 0x9f, 0x98, 0x80]);
	});
});

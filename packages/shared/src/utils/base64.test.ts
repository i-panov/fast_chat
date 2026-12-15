import { describe, expect, it } from "vitest";
import {
	decodeBase64,
	encodeBase64,
	encodeBase64Url,
	samePublicKey,
} from "./base64.ts";

describe("base64", () => {
	it("round-trips binary data including all byte values", () => {
		const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
		expect(Array.from(decodeBase64(encodeBase64Url(bytes)))).toEqual(
			Array.from(bytes),
		);
		expect(Array.from(decodeBase64(encodeBase64(bytes)))).toEqual(
			Array.from(bytes),
		);
	});

	it("matches standard and URL-safe encodings", () => {
		const bytes = Uint8Array.from([0xfb, 0xff, 0xfe, 0x01]);
		expect(encodeBase64(bytes)).toBe("+//+AQ==");
		expect(encodeBase64Url(bytes)).toBe("-__-AQ");
	});

	it("accepts padded and unpadded forms", () => {
		const bytes = Uint8Array.from([1, 2, 3, 4, 5]);
		const url = encodeBase64Url(bytes);
		expect(Array.from(decodeBase64(`${url}=`))).toEqual(Array.from(bytes));
		const std = encodeBase64(bytes);
		expect(Array.from(decodeBase64(std))).toEqual(Array.from(bytes));
	});

	it("rejects invalid characters", () => {
		expect(() => decodeBase64("abc$")).toThrow("invalid base64");
	});

	it("rejects invalid lengths instead of dropping trailing digits", () => {
		expect(() => decodeBase64("A")).toThrow("invalid base64");
		expect(() => decodeBase64("ABCDE")).toThrow("invalid base64");
	});

	it("compares keys across padded and URL-safe spellings", () => {
		const bytes = Uint8Array.from([0xfb, 0xff, 0x01]);
		expect(samePublicKey(encodeBase64(bytes), encodeBase64Url(bytes))).toBe(
			true,
		);
		expect(samePublicKey("not base64!", "not base64!")).toBe(true);
	});
});

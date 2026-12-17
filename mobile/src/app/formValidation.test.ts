import { describe, expect, it } from "vitest";
import {
	MAX_DISPLAY_NAME,
	MAX_GROUP_NAME,
	runeLength,
	stripControlChars,
	validateDisplayName,
	validateGroupName,
} from "./formValidation.ts";

describe("mobile form validation", () => {
	it("counts runes rather than UTF-16 code units", () => {
		expect(runeLength("😀")).toBe(1);
		expect(runeLength("abc")).toBe(3);
	});

	it("strips control and bidi characters from editable names", () => {
		expect(stripControlChars("A\u0000B\u202eC")).toBe("ABC");
		expect(stripControlChars(" Alice ")).toBe(" Alice ");
	});

	it("accepts trimmed display names within the rune limit", () => {
		expect(validateDisplayName("  Alice  ")).toBeNull();
		expect(validateDisplayName("😀".repeat(MAX_DISPLAY_NAME))).toBeNull();
		expect(validateDisplayName("   ")).not.toBeNull();
		expect(
			validateDisplayName("a".repeat(MAX_DISPLAY_NAME + 1)),
		).not.toBeNull();
	});

	it("validates group names", () => {
		expect(validateGroupName("Team")).toBeNull();
		expect(validateGroupName("x".repeat(MAX_GROUP_NAME))).toBeNull();
		expect(validateGroupName("")).not.toBeNull();
		expect(validateGroupName("x".repeat(MAX_GROUP_NAME + 1))).not.toBeNull();
	});
});

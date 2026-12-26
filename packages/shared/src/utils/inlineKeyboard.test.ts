import { describe, expect, it } from "vitest";
import {
	activeInlineKeyboard,
	inlineKeyboardButtonKind,
	inlineKeyboardButtonWeight,
	inlineKeyboardRows,
} from "./inlineKeyboard.ts";

describe("inlineKeyboard helpers", () => {
	it("filters empty rows and tolerates missing markup", () => {
		expect(inlineKeyboardRows(undefined)).toEqual([]);
		expect(
			inlineKeyboardRows({
				inline_keyboard: [[], [{ text: "Yes", callback_data: "yes" }]],
			}),
		).toEqual([[{ text: "Yes", callback_data: "yes" }]]);
	});

	it("classifies URL, callback and inert buttons", () => {
		expect(
			inlineKeyboardButtonKind({ text: "Docs", url: "https://example.com" }),
		).toBe("url");
		expect(
			inlineKeyboardButtonKind({ text: "Files", url: "javascript:alert(1)" }),
		).toBe("none");
		expect(
			inlineKeyboardButtonKind({ text: "Yes", callback_data: "yes" }),
		).toBe("callback");
		expect(inlineKeyboardButtonKind({ text: "Label" })).toBe("none");
	});

	it("gives longer labels more flex weight without unbounded growth", () => {
		expect(inlineKeyboardButtonWeight("No")).toBe(1);
		expect(inlineKeyboardButtonWeight("Approve")).toBe(2);
		expect(inlineKeyboardButtonWeight("Approve for this whole session")).toBe(
			3,
		);
		expect(inlineKeyboardButtonWeight("x".repeat(200))).toBe(3);
	});
});

describe("activeInlineKeyboard", () => {
	const markup = {
		inline_keyboard: [[{ text: "Approve", callback_data: "approve" }]],
	};

	it("exposes the last message keyboard for the composer panel", () => {
		expect(
			activeInlineKeyboard([{ id: "m1" }, { id: "m2", replyMarkup: markup }]),
		).toEqual({
			messageId: "m2",
			markup,
		});
	});

	it("ignores messages without a usable keyboard", () => {
		expect(activeInlineKeyboard([])).toBeNull();
		expect(
			activeInlineKeyboard([{ id: "m1", replyMarkup: markup }, { id: "m2" }]),
		).toBeNull();
		expect(
			activeInlineKeyboard([
				{ id: "m1", replyMarkup: { inline_keyboard: [] } },
			]),
		).toBeNull();
	});
});

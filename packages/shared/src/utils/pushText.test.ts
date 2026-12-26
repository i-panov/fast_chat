import { describe, expect, it } from "vitest";
import {
	callPushBody,
	callPushTitle,
	pushLanguage,
	pushTitleWithAlias,
} from "./pushText.ts";

describe("pushLanguage", () => {
	it("prefers the language stored by the app", () => {
		expect(pushLanguage("ru", "en-US")).toBe("ru");
		expect(pushLanguage("en", "ru-RU")).toBe("en");
	});

	it("falls back to the device language", () => {
		expect(pushLanguage(undefined, "ru-RU")).toBe("ru");
		expect(pushLanguage(undefined, "de-DE")).toBe("en");
	});
});

describe("callPushTitle", () => {
	it("keeps the caller name", () => {
		expect(callPushTitle("Alice", "direct", "ru")).toBe("Alice");
	});

	it("localizes an unknown caller", () => {
		expect(callPushTitle("", "direct", "ru")).toBe("Неизвестный");
		expect(callPushTitle("", "group", "en")).toBe("Unknown");
	});
});

describe("callPushBody", () => {
	it("names the group chat", () => {
		expect(callPushBody("group", "Team", "ru")).toBe(
			"Групповой звонок в «Team»",
		);
		expect(callPushBody("group", "Team", "en")).toBe('Group call in "Team"');
	});

	it("falls back to a generic group body without a name", () => {
		expect(callPushBody("group", undefined, "ru")).toBe("Групповой звонок");
	});

	it("keeps the message body untouched", () => {
		expect(callPushBody(undefined, undefined, "ru")).toBe("");
		expect(callPushBody("direct", undefined, "ru")).toBe("Входящий звонок");
	});
});

describe("pushTitleWithAlias", () => {
	it("replaces the sender nickname with a private alias", () => {
		expect(pushTitleWithAlias("Alice", "u1", "Alice", { u1: "Bestie" })).toBe(
			"Bestie",
		);
	});

	it("leaves chat names and unknown senders untouched", () => {
		expect(pushTitleWithAlias("Team", "u1", "Alice", { u1: "Bestie" })).toBe(
			"Team",
		);
		expect(pushTitleWithAlias("Alice", "u2", "Alice", { u1: "Bestie" })).toBe(
			"Alice",
		);
		expect(pushTitleWithAlias("Alice", "u1", "Alice", { u1: "   " })).toBe(
			"Alice",
		);
		expect(pushTitleWithAlias("Alice", "", "Alice", { u1: "Bestie" })).toBe(
			"Alice",
		);
	});
});

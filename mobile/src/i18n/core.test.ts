import { describe, expect, it } from "vitest";
import { interpolate, translateFor } from "./core.ts";

describe("mobile i18n core", () => {
	it("falls back to the key and interpolates placeholders", () => {
		expect(translateFor("en", "Hello {{name}}", { name: "Ann" })).toBe(
			"Hello Ann",
		);
		expect(interpolate("{{count}} files", { count: 3 })).toBe("3 files");
	});

	it("returns translations for supported locales", () => {
		expect(translateFor("en", "chat.newChat")).toBe("New chat");
		expect(translateFor("ru", "chat.newChat")).toBe("Новый чат");
	});
});

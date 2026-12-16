import { afterEach, describe, expect, it, vi } from "vitest";
import { onNotification } from "../../utils/notify.ts";
import { setWebTranslator, webNotifications } from "../notifications.ts";

afterEach(() => {
	setWebTranslator(null);
});

describe("web notifications", () => {
	it("emits synchronously through the registered translator", () => {
		const translator = vi.fn(
			(key: string, options?: Record<string, unknown>) => {
				const name = typeof options?.name === "string" ? options.name : "";
				return `${key}:${name}`;
			},
		);
		setWebTranslator(translator);
		const seen: Array<{ message: string; type: string }> = [];
		const off = onNotification((n) => seen.push(n));

		webNotifications.notify("chat.pinFailed", { name: "x" });

		off();
		expect(translator).toHaveBeenCalledWith("chat.pinFailed", { name: "x" });
		expect(seen).toEqual([{ message: "chat.pinFailed:x", type: "error" }]);
	});

	it("falls back to the raw key before i18n is registered", () => {
		const seen: string[] = [];
		const off = onNotification((n) => seen.push(n.message));

		webNotifications.notify("chat.intentFailed");

		off();
		expect(seen).toEqual(["chat.intentFailed"]);
	});
});

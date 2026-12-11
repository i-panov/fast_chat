import { describe, expect, it, vi } from "vitest";
import {
	emitNotification,
	notifyOfflineHistoryOnce,
	onNotification,
} from "./notify.ts";

describe("notifications", () => {
	it("delivers the message with the default error type", () => {
		const seen: Array<{ message: string; type: string }> = [];
		const off = onNotification((n) => seen.push(n));

		emitNotification("boom");

		expect(seen).toEqual([{ message: "boom", type: "error" }]);
		off();
	});

	it("delivers info notifications", () => {
		const seen: Array<{ message: string; type: string }> = [];
		const off = onNotification((n) => seen.push(n));

		emitNotification("hi", "info");

		expect(seen).toEqual([{ message: "hi", type: "info" }]);
		off();
	});

	it("warns about offline history only once per conversation", () => {
		// The message is caller-translated (see notify.ts): asserting the
		// exact strings keeps this file free of the i18n singleton, so the
		// global translator never initializes in this suite.
		const seen: string[] = [];
		const off = onNotification((n) => seen.push(n.message));

		notifyOfflineHistoryOnce("alice:chat-1", "HINT");
		notifyOfflineHistoryOnce("alice:chat-1", "HINT");
		notifyOfflineHistoryOnce("alice:chat-2", "HINT");

		expect(seen).toEqual(["HINT", "HINT"]);
		off();
	});

	it("stops delivering after unsubscribe", () => {
		const fn = vi.fn();
		const off = onNotification(fn);
		off();

		emitNotification("late");

		expect(fn).not.toHaveBeenCalled();
	});
});

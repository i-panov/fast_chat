import { afterEach, describe, expect, it, vi } from "vitest";
import {
	registerPeriodicOutboxSync,
	webBackgroundSync,
} from "../backgroundSync.ts";

afterEach(() => {
	Reflect.deleteProperty(navigator, "serviceWorker");
});

describe("web background sync adapter", () => {
	it("registers both one-shot and periodic outbox tags", async () => {
		const sync = vi.fn(() => Promise.resolve());
		const periodicSync = vi.fn(() => Promise.resolve());
		Object.defineProperty(navigator, "serviceWorker", {
			configurable: true,
			value: {
				ready: Promise.resolve({
					sync: { register: sync },
					periodicSync: { register: periodicSync },
				}),
			},
		});

		webBackgroundSync.register();
		registerPeriodicOutboxSync();

		await vi.waitFor(() => {
			expect(sync).toHaveBeenCalledWith("fastchat-outbox");
			expect(periodicSync).toHaveBeenCalledWith("fastchat-outbox", {
				minInterval: 15 * 60 * 1000,
			});
		});
	});
});

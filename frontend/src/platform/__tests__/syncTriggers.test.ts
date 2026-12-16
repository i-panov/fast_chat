import { afterEach, describe, expect, it, vi } from "vitest";
import { installWebSyncTriggers } from "../syncTriggers.ts";

let messageHandler: ((event: { data: unknown }) => void) | null = null;
let cleanup: (() => void) | null = null;

afterEach(() => {
	cleanup?.();
	cleanup = null;
	messageHandler = null;
	Reflect.deleteProperty(navigator, "serviceWorker");
});

describe("web sync triggers", () => {
	it("wires service-worker messages, periodic sync and pagehide", async () => {
		const periodicSync = vi.fn(() => Promise.resolve());
		Object.defineProperty(navigator, "serviceWorker", {
			configurable: true,
			value: {
				addEventListener: (
					type: string,
					handler: (event: { data: unknown }) => void,
				) => {
					if (type === "message") messageHandler = handler;
				},
				removeEventListener: (
					type: string,
					handler: (event: { data: unknown }) => void,
				) => {
					if (type === "message" && messageHandler === handler) {
						messageHandler = null;
					}
				},
				ready: Promise.resolve({
					periodicSync: { register: periodicSync },
				}),
			},
		});
		const schedule = vi.fn();
		const register = vi.fn();

		cleanup = installWebSyncTriggers(schedule, register);
		messageHandler?.({ data: { type: "FASTCHAT_SYNC" } });
		window.dispatchEvent(new Event("pagehide"));

		expect(schedule).toHaveBeenCalledTimes(1);
		expect(register).toHaveBeenCalledTimes(1);
		await vi.waitFor(() => {
			expect(periodicSync).toHaveBeenCalledWith("fastchat-outbox", {
				minInterval: 15 * 60 * 1000,
			});
		});
	});
});

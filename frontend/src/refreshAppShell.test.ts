import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refreshAppShell } from "./refreshAppShell.ts";

describe("refreshAppShell", () => {
	const reload = vi.fn();
	let originalLocation: Location;

	beforeEach(() => {
		vi.clearAllMocks();
		vi.unstubAllGlobals();
		originalLocation = window.location;
		Object.defineProperty(window, "location", {
			configurable: true,
			value: { ...window.location, reload },
		});
		localStorage.setItem("accounts", JSON.stringify([{ token: "tok" }]));
	});

	afterEach(() => {
		Object.defineProperty(window, "location", {
			configurable: true,
			value: originalLocation,
		});
		localStorage.clear();
	});

	it("clears caches, notifies the worker, reloads, and keeps the session", async () => {
		const deleted: string[] = [];
		vi.stubGlobal("caches", {
			keys: () => Promise.resolve(["a", "b"]),
			delete: (name: string) => {
				deleted.push(name);
				return Promise.resolve(true);
			},
		});
		const postMessage = vi.fn();
		Object.defineProperty(navigator, "serviceWorker", {
			value: { controller: { postMessage } },
			configurable: true,
		});

		await refreshAppShell();

		expect(deleted.sort()).toEqual(["a", "b"]);
		expect(postMessage).toHaveBeenCalledWith({ type: "CLEAR_SW_CACHES" });
		expect(reload).toHaveBeenCalledTimes(1);
		expect(localStorage.getItem("accounts")).not.toBeNull();
	});

	it("still reloads when caches are unavailable", async () => {
		vi.stubGlobal("caches", undefined);
		Object.defineProperty(navigator, "serviceWorker", {
			value: undefined,
			configurable: true,
		});

		await refreshAppShell();

		expect(reload).toHaveBeenCalledTimes(1);
	});
});

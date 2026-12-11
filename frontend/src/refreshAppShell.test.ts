import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refreshAppShell } from "./refreshAppShell.ts";

const VOLATILE = "workbox-runtime-file-cache";
const PRECACHE = "workbox-precache-v2-http://localhost/";
const PREFS = "fastchat-prefs";

describe("refreshAppShell", () => {
	let reload: ReturnType<typeof vi.fn>;
	let originalLocation: Location;

	beforeEach(() => {
		vi.clearAllMocks();
		vi.unstubAllGlobals();
		originalLocation = window.location;
		reload = vi.fn();
		Object.defineProperty(window, "location", {
			configurable: true,
			value: { ...window.location, reload },
		});
	});

	afterEach(() => {
		Object.defineProperty(window, "location", {
			configurable: true,
			value: originalLocation,
		});
	});

	it("drops only the volatile caches, keeping the offline precache", async () => {
		const deleted: string[] = [];
		vi.stubGlobal("caches", {
			keys: () => Promise.resolve([VOLATILE, PRECACHE, PREFS]),
			delete: (name: string) => {
				deleted.push(name);
				return Promise.resolve(true);
			},
		});
		const postMessage = vi.fn();
		const update = vi.fn(() => Promise.resolve(true));
		Object.defineProperty(navigator, "serviceWorker", {
			value: {
				controller: { postMessage },
				getRegistration: () => Promise.resolve({ update }),
			},
			configurable: true,
		});

		await refreshAppShell();

		// The precache is the offline shell and the prefs cache carries the
		// push language: wiping either breaks behaviour a reload cannot fix.
		expect(deleted).toEqual([VOLATILE]);
		expect(postMessage).toHaveBeenCalledWith({ type: "CLEAR_SW_CACHES" });
		expect(update).toHaveBeenCalledTimes(1);
		expect(reload).toHaveBeenCalledTimes(1);
	});

	it("never clears the session or storage", async () => {
		vi.stubGlobal("caches", {
			keys: () => Promise.resolve([]),
			delete: () => Promise.resolve(true),
		});
		localStorage.setItem("accounts", JSON.stringify([{ token: "tok" }]));
		const removeItem = vi.spyOn(Storage.prototype, "removeItem");
		const clear = vi.spyOn(Storage.prototype, "clear");

		await refreshAppShell();

		expect(removeItem).not.toHaveBeenCalled();
		expect(clear).not.toHaveBeenCalled();
		expect(localStorage.getItem("accounts")).not.toBeNull();
		removeItem.mockRestore();
		clear.mockRestore();
		localStorage.clear();
	});

	it("still reloads when caches and service workers are unavailable", async () => {
		vi.stubGlobal("caches", undefined);
		Object.defineProperty(navigator, "serviceWorker", {
			value: undefined,
			configurable: true,
		});

		await refreshAppShell();

		expect(reload).toHaveBeenCalledTimes(1);
	});
});

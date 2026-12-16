import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearAllData } from "./clearAllData.ts";
import { LANGUAGE_PREFERENCE_KEY } from "./languagePreference.ts";

vi.mock("@fastchat/shared/api", () => ({
	revokeSession: vi.fn(() => Promise.resolve()),
}));

const { revokeSession } = await import("@fastchat/shared/api");

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	vi.clearAllMocks();
});

describe("clearAllData", () => {
	it("clears storages but preserves the language", async () => {
		localStorage.setItem(LANGUAGE_PREFERENCE_KEY, "system");
		localStorage.setItem("i18nextLng", "ru");
		localStorage.setItem("other", "x");
		sessionStorage.setItem("s", "y");

		const result = await clearAllData();

		expect(result.ok).toBe(true);
		expect(localStorage.getItem(LANGUAGE_PREFERENCE_KEY)).toBe("system");
		expect(localStorage.getItem("i18nextLng")).toBeNull();
		expect(localStorage.getItem("other")).toBeNull();
		expect(sessionStorage.getItem("s")).toBeNull();
	});

	it("revokes the stored session before wiping the token", async () => {
		localStorage.setItem(
			"accounts",
			JSON.stringify([{ token: "tok", user: { id: "a:test", nick: "a" } }]),
		);

		await clearAllData();

		expect(revokeSession).toHaveBeenCalledWith("tok");
		expect(localStorage.getItem("accounts")).toBeNull();
	});

	it("reports databases that survived the blocked delete", async () => {
		const original = indexedDB.databases?.bind(indexedDB);
		Object.defineProperty(indexedDB, "databases", {
			value: () => Promise.resolve([{ name: "fast_chat_alice:test" }]),
			configurable: true,
		});

		try {
			const result = await clearAllData();

			expect(result.ok).toBe(false);
			expect(result.remainingDatabases).toEqual(["fast_chat_alice:test"]);
		} finally {
			Object.defineProperty(indexedDB, "databases", {
				value: original,
				configurable: true,
			});
		}
	});

	it("resolves without a stored language", async () => {
		localStorage.setItem("other", "x");

		await clearAllData();

		expect(localStorage.length).toBe(0);
	});

	it("unsubscribes push, clears caches and unregisters the worker", async () => {
		const unsubscribe = vi.fn(() => Promise.resolve(true));
		const unregister = vi.fn(() => Promise.resolve(true));
		const cacheDelete = vi.fn((_name: string) => Promise.resolve(true));
		Object.defineProperty(navigator, "serviceWorker", {
			value: {
				ready: Promise.resolve({
					pushManager: {
						getSubscription: () => Promise.resolve({ unsubscribe }),
					},
				}),
				getRegistration: () => Promise.resolve({ unregister }),
			},
			configurable: true,
		});
		vi.stubGlobal("caches", {
			keys: () => Promise.resolve(["v1", "v2"]),
			delete: cacheDelete,
		});

		await clearAllData();

		expect(unsubscribe).toHaveBeenCalledTimes(1);
		expect(cacheDelete).toHaveBeenCalledWith("v1");
		expect(cacheDelete).toHaveBeenCalledWith("v2");
		expect(unregister).toHaveBeenCalledTimes(1);

		vi.unstubAllGlobals();
		Reflect.deleteProperty(navigator, "serviceWorker");
	});

	it("skips push when there is no subscription", async () => {
		const getSubscription = vi.fn(() => Promise.resolve(null));
		Object.defineProperty(navigator, "serviceWorker", {
			value: {
				ready: Promise.resolve({ pushManager: { getSubscription } }),
				getRegistration: () => Promise.resolve(null),
			},
			configurable: true,
		});

		await clearAllData();

		expect(getSubscription).toHaveBeenCalledTimes(1);

		Reflect.deleteProperty(navigator, "serviceWorker");
	});
});

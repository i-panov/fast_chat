import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppUpdate } from "./useAppUpdate.ts";

vi.mock("@fastchat/shared/api", () => ({
	getConfig: vi.fn(
		(): Promise<{
			messageEditTTL: number;
			messageDeleteTTL: number;
			webClientVersion?: string;
		}> => Promise.resolve({ messageEditTTL: 0, messageDeleteTTL: 0 }),
	),
}));

// Mutable so a single suite can cover both a known build and the "no
// version baked in" case of older bundles.
const versionState = vi.hoisted(() => ({ value: "7" }));

vi.mock("../appVersion.ts", () => ({
	get APP_VERSION() {
		return versionState.value;
	},
	APP_COMMIT: "abc1234",
}));

import { getConfig } from "@fastchat/shared/api";

const mockedGetConfig = vi.mocked(getConfig);
const DISMISSED_KEY = "update.dismissedWebClient";

interface FakeWorker {
	state: string;
	listeners: Map<string, Set<() => void>>;
	addEventListener: (type: string, fn: () => void) => void;
	removeEventListener: (type: string, fn: () => void) => void;
	postMessage: (msg: unknown) => void;
}

function makeWorker(state = "installing"): FakeWorker {
	const listeners = new Map<string, Set<() => void>>();
	return {
		state,
		listeners,
		addEventListener: vi.fn((type: string, fn: () => void) => {
			let set = listeners.get(type);
			if (set === undefined) {
				set = new Set();
				listeners.set(type, set);
			}
			set.add(fn);
		}),
		removeEventListener: vi.fn((type: string, fn: () => void) => {
			listeners.get(type)?.delete(fn);
		}),
		postMessage: vi.fn(),
	};
}

interface FakeRegistration {
	installing: FakeWorker | null;
	waiting: FakeWorker | null;
	update: () => Promise<boolean>;
	listeners: Map<string, Set<() => void>>;
	addEventListener: (type: string, fn: () => void) => void;
	removeEventListener: (type: string, fn: () => void) => void;
}

function makeRegistration(): FakeRegistration {
	const listeners = new Map<string, Set<() => void>>();
	return {
		installing: null,
		waiting: null,
		update: vi.fn(() => Promise.resolve(true)),
		listeners,
		addEventListener: vi.fn((type: string, fn: () => void) => {
			let set = listeners.get(type);
			if (set === undefined) {
				set = new Set();
				listeners.set(type, set);
			}
			set.add(fn);
		}),
		removeEventListener: vi.fn((type: string, fn: () => void) => {
			listeners.get(type)?.delete(fn);
		}),
	};
}

function fireWorker(worker: FakeWorker, type: string): void {
	for (const fn of worker.listeners.get(type) ?? []) fn();
}

function installSW(overrides: Record<string, unknown>): void {
	Object.defineProperty(navigator, "serviceWorker", {
		value: {
			controller: null,
			getRegistration: () => Promise.resolve(undefined),
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			...overrides,
		},
		configurable: true,
	});
}

describe("useAppUpdate", () => {
	const originalSW = Object.getOwnPropertyDescriptor(
		navigator,
		"serviceWorker",
	);

	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		versionState.value = "7";
		delete (navigator as unknown as Record<string, unknown>).serviceWorker;
		mockedGetConfig.mockResolvedValue({
			messageEditTTL: 0,
			messageDeleteTTL: 0,
		});
	});

	afterEach(() => {
		if (originalSW === undefined) {
			delete (navigator as unknown as Record<string, unknown>).serviceWorker;
		} else {
			Object.defineProperty(navigator, "serviceWorker", originalSW);
		}
	});

	it("stays quiet without service workers until the server build is newer", async () => {
		const { result } = renderHook(() => useAppUpdate());
		await waitFor(() => {
			expect(result.current.updateAvailable).toBe(false);
		});

		mockedGetConfig.mockResolvedValue({
			messageEditTTL: 0,
			messageDeleteTTL: 0,
			webClientVersion: "9",
		});
		act(() => {
			window.dispatchEvent(new Event("online"));
		});
		await waitFor(() => {
			expect(result.current.updateAvailable).toBe(true);
		});
	});

	it("ignores unparsable and empty versions", async () => {
		mockedGetConfig.mockResolvedValue({
			messageEditTTL: 0,
			messageDeleteTTL: 0,
			webClientVersion: "dev",
		});
		const { result } = renderHook(() => useAppUpdate());
		await waitFor(() => {
			expect(result.current.serverVersion).toBe("dev");
		});
		expect(result.current.updateAvailable).toBe(false);

		mockedGetConfig.mockResolvedValue({
			messageEditTTL: 0,
			messageDeleteTTL: 0,
			webClientVersion: "",
		});
		act(() => {
			window.dispatchEvent(new Event("online"));
		});
		// An empty counter is "unknown", not a version: it must not overwrite
		// the last known value nor trigger the banner.
		await waitFor(() => {
			expect(result.current.serverVersion).toBe("dev");
		});
	});

	it("leaves a client with no baked version alone", async () => {
		// An older bundle (built before the counter existed) reports "dev".
		// There are no honest numbers to show, so the banner stays quiet and
		// the worker path is what catches an actual new bundle.
		versionState.value = "dev";
		mockedGetConfig.mockResolvedValue({
			messageEditTTL: 0,
			messageDeleteTTL: 0,
			webClientVersion: "3",
		});
		const { result } = renderHook(() => useAppUpdate());
		await waitFor(() => {
			expect(result.current.serverVersion).toBe("3");
		});
		expect(result.current.updateAvailable).toBe(false);
	});

	it("reports the reason so the banner can word itself honestly", async () => {
		mockedGetConfig.mockResolvedValue({
			messageEditTTL: 0,
			messageDeleteTTL: 0,
			webClientVersion: "9",
		});
		const { result } = renderHook(() => useAppUpdate());
		await waitFor(() => {
			expect(result.current.updateAvailable).toBe(true);
		});
		expect(result.current.updateReason).toBe("version");
	});

	it("tolerates a partial service worker stub without throwing", async () => {
		// routes.test.tsx runs the root layout in an environment whose
		// navigator.serviceWorker has only add/removeEventListener.
		Object.defineProperty(navigator, "serviceWorker", {
			value: { addEventListener: vi.fn(), removeEventListener: vi.fn() },
			configurable: true,
		});
		mockedGetConfig.mockResolvedValue({
			messageEditTTL: 0,
			messageDeleteTTL: 0,
			webClientVersion: "9",
		});
		const { result } = renderHook(() => useAppUpdate());
		await waitFor(() => {
			expect(result.current.updateAvailable).toBe(true);
		});
	});

	it("fires on an installed worker only while controlled", async () => {
		const installing = makeWorker("installing");
		const registration = makeRegistration();
		registration.installing = installing;
		installSW({
			getRegistration: () => Promise.resolve(registration),
		});

		const { result } = renderHook(() => useAppUpdate());
		await waitFor(() => {
			expect(registration.update).toHaveBeenCalled();
		});

		// No controller yet: an installing worker alone is not an update.
		act(() => {
			installing.state = "installed";
			fireWorker(installing, "statechange");
		});
		expect(result.current.updateAvailable).toBe(false);

		// Once controlled, the same transition means fresh assets are cached.
		installSW({
			controller: {},
			getRegistration: () => Promise.resolve(registration),
		});
		act(() => {
			fireWorker(installing, "statechange");
		});
		await waitFor(() => {
			expect(result.current.updateAvailable).toBe(true);
		});
	});

	it("dismisses the advertised build and prompts again on a newer one", async () => {
		mockedGetConfig.mockResolvedValue({
			messageEditTTL: 0,
			messageDeleteTTL: 0,
			webClientVersion: "9",
		});
		const { result } = renderHook(() => useAppUpdate());
		await waitFor(() => {
			expect(result.current.updateAvailable).toBe(true);
		});

		act(() => {
			result.current.dismissUpdate();
		});
		expect(localStorage.getItem(DISMISSED_KEY)).toBe("9");
		expect(result.current.updateAvailable).toBe(false);

		// Same build stays hidden...
		act(() => {
			window.dispatchEvent(new Event("online"));
		});
		await waitFor(() => {
			expect(result.current.updateAvailable).toBe(false);
		});

		// ...but a newer deployment prompts again.
		mockedGetConfig.mockResolvedValue({
			messageEditTTL: 0,
			messageDeleteTTL: 0,
			webClientVersion: "10",
		});
		act(() => {
			window.dispatchEvent(new Event("online"));
		});
		await waitFor(() => {
			expect(result.current.updateAvailable).toBe(true);
		});
	});

	it("dismisses a service-worker-only prompt without a server version", async () => {
		const installing = makeWorker("installed");
		const registration = makeRegistration();
		registration.installing = installing;
		installSW({
			controller: {},
			getRegistration: () => Promise.resolve(registration),
		});

		const { result } = renderHook(() => useAppUpdate());
		await waitFor(() => {
			expect(result.current.updateAvailable).toBe(true);
		});
		expect(result.current.serverVersion).toBeNull();

		act(() => {
			result.current.dismissUpdate();
		});
		expect(localStorage.getItem(DISMISSED_KEY)).toBe("sw");
		expect(result.current.updateAvailable).toBe(false);
	});

	it("applyUpdate reloads the page", () => {
		const reload = vi.fn();
		Object.defineProperty(window, "location", {
			value: { ...window.location, reload },
			configurable: true,
			writable: true,
		});

		const { result } = renderHook(() => useAppUpdate());
		act(() => {
			result.current.applyUpdate();
		});
		expect(reload).toHaveBeenCalledTimes(1);
	});
});

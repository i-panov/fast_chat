import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppUpdate } from "./useAppUpdate.ts";

vi.mock("../api.ts", () => ({
	getConfig: vi.fn(
		(): Promise<{
			messageEditTTL: number;
			messageDeleteTTL: number;
			webClientVersion?: string;
		}> => Promise.resolve({ messageEditTTL: 0, messageDeleteTTL: 0 }),
	),
}));

vi.mock("../appVersion.ts", () => ({
	APP_VERSION: "7",
	APP_COMMIT: "abc1234",
}));

import { getConfig } from "../api.ts";

const mockedGetConfig = vi.mocked(getConfig);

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

function fire(worker: FakeWorker, type: string): void {
	for (const fn of worker.listeners.get(type) ?? []) fn();
}

describe("useAppUpdate", () => {
	const originalSW = Object.getOwnPropertyDescriptor(
		navigator,
		"serviceWorker",
	);

	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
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
		// Force a re-check through the online path (jsdom documents are
		// never "visible", so the visibility branch would not fire here).
		act(() => {
			window.dispatchEvent(new Event("online"));
		});
		await waitFor(() => {
			expect(result.current.updateAvailable).toBe(true);
		});
	});

	it("ignores unparsable versions", async () => {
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
	});

	it("fires on an installed worker while controlled, and dismiss lasts until the next build", async () => {
		const installing = makeWorker("installing");
		const registration = makeRegistration();
		registration.installing = installing;
		Object.defineProperty(navigator, "serviceWorker", {
			value: {
				controller: null,
				getRegistration: () => Promise.resolve(registration),
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
			},
			configurable: true,
		});

		const { result } = renderHook(() => useAppUpdate());
		await waitFor(() => {
			expect(registration.update).toHaveBeenCalled();
		});

		// No controller yet: an installing worker alone is not an update.
		act(() => {
			installing.state = "installed";
			fire(installing, "statechange");
		});
		expect(result.current.updateAvailable).toBe(false);

		// Once controlled, the same transition means fresh assets are cached.
		Object.defineProperty(navigator, "serviceWorker", {
			value: {
				controller: {},
				getRegistration: () => Promise.resolve(registration),
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
			},
			configurable: true,
		});
		act(() => {
			fire(installing, "statechange");
		});
		await waitFor(() => {
			expect(result.current.updateAvailable).toBe(true);
		});

		// Dismissing stores the advertised build and hides the banner until
		// the server advertises a newer one — even for the SW path.
		mockedGetConfig.mockResolvedValue({
			messageEditTTL: 0,
			messageDeleteTTL: 0,
			webClientVersion: "9",
		});
		act(() => {
			window.dispatchEvent(new Event("online"));
		});
		await waitFor(() => {
			expect(result.current.serverVersion).toBe("9");
		});
		act(() => {
			result.current.dismissUpdate();
		});
		expect(localStorage.getItem("update.dismissedWebClient")).toBe("9");
		expect(result.current.updateAvailable).toBe(false);
	});

	it("applyUpdate nudges the waiting worker and reloads on take-over", async () => {
		const waiting = makeWorker("installed");
		const registration = makeRegistration();
		registration.waiting = waiting;
		const swListeners = new Map<string, Set<(...args: unknown[]) => void>>();
		const reload = vi.fn();
		Object.defineProperty(window, "location", {
			value: { ...window.location, reload },
			configurable: true,
			writable: true,
		});
		Object.defineProperty(navigator, "serviceWorker", {
			value: {
				controller: {},
				getRegistration: () => Promise.resolve(registration),
				addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
					let set = swListeners.get(type);
					if (set === undefined) {
						set = new Set();
						swListeners.set(type, set);
					}
					set.add(fn);
				},
				removeEventListener: vi.fn(),
			},
			configurable: true,
		});

		const { result } = renderHook(() => useAppUpdate());
		await waitFor(() => {
			expect(result.current.updateAvailable).toBe(true);
		});

		act(() => {
			result.current.applyUpdate();
		});
		await waitFor(() => {
			expect(waiting.postMessage).toHaveBeenCalledWith({
				type: "SKIP_WAITING",
			});
		});
		act(() => {
			for (const fn of swListeners.get("controllerchange") ?? []) fn();
		});
		expect(reload).toHaveBeenCalledTimes(1);
	});
});

import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderScreen } from "../../test/renderScreen.tsx";
import {
	noteMobileUserActivity,
	useMobileLocalLock,
} from "../hooks/useMobileLocalLock.ts";

const mocks = vi.hoisted(() => {
	const appStateListeners = new Set<(state: string) => void>();
	const settings: { inactivityMs: number | null; backgroundMs: number | null } =
		{
			inactivityMs: 500,
			backgroundMs: null,
		};
	return {
		requestLocalLock: vi.fn(),
		settings,
		appState: {
			current: "active",
			emit(next: string) {
				this.current = next;
				for (const listener of appStateListeners) listener(next);
			},
			addEventListener(_event: string, listener: (state: string) => void) {
				appStateListeners.add(listener);
				return {
					remove: () => {
						appStateListeners.delete(listener);
					},
				};
			},
			clear() {
				appStateListeners.clear();
			},
		},
	};
});

vi.mock("react-native", async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return { ...actual, AppState: mocks.appState };
});

vi.mock("@fastchat/shared/e2ee/keys", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@fastchat/shared/e2ee/keys")>();
	return {
		...actual,
		hasLocalLock: async () => true,
		isLocalLockUnlocked: () => true,
	};
});

vi.mock("@fastchat/shared/e2ee/localLock", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@fastchat/shared/e2ee/localLock")>();
	return {
		...actual,
		requestLocalLock: mocks.requestLocalLock,
		onLocalLockChanged: () => () => undefined,
	};
});

vi.mock("@fastchat/shared/e2ee/localLockSettings", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("@fastchat/shared/e2ee/localLockSettings")
		>();
	return {
		...actual,
		getLocalLockSettings: async () => ({
			...mocks.settings,
			lockOnFreeze: false,
			lockAfterSleep: false,
		}),
		onLocalLockSettingsChanged: () => () => undefined,
	};
});

function Harness() {
	useMobileLocalLock("tok");
	return null;
}

async function settle(): Promise<void> {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.settings.inactivityMs = 500;
	mocks.settings.backgroundMs = null;
	mocks.appState.current = "active";
	mocks.appState.clear();
});

describe("useMobileLocalLock inactivity", () => {
	it("locks after the configured inactivity interval and activity postpones it", async () => {
		vi.useFakeTimers();
		try {
			const rendered = await renderScreen(<Harness />);
			try {
				await settle();
				await act(async () => {
					vi.advanceTimersByTime(300);
				});
				expect(mocks.requestLocalLock).not.toHaveBeenCalled();
				noteMobileUserActivity();
				await act(async () => {
					vi.advanceTimersByTime(300);
				});
				expect(mocks.requestLocalLock).not.toHaveBeenCalled();
				await act(async () => {
					vi.advanceTimersByTime(250);
				});
				expect(mocks.requestLocalLock).toHaveBeenCalledWith(false);
			} finally {
				await rendered.unmount();
			}
		} finally {
			vi.useRealTimers();
		}
	});

	it("locks after the configured background timeout", async () => {
		mocks.settings.inactivityMs = null;
		mocks.settings.backgroundMs = 500;
		vi.useFakeTimers();
		try {
			const rendered = await renderScreen(<Harness />);
			try {
				await settle();
				await act(async () => {
					mocks.appState.emit("background");
					vi.advanceTimersByTime(600);
					mocks.appState.emit("active");
				});
				expect(mocks.requestLocalLock).toHaveBeenCalledWith(false);
			} finally {
				await rendered.unmount();
			}
		} finally {
			vi.useRealTimers();
		}
	});

	it("locks on return from background when inactivity elapsed", async () => {
		mocks.settings.inactivityMs = 500;
		mocks.settings.backgroundMs = null;
		vi.useFakeTimers();
		try {
			const rendered = await renderScreen(<Harness />);
			try {
				await settle();
				await act(async () => {
					mocks.appState.emit("background");
					vi.advanceTimersByTime(600);
					mocks.appState.emit("active");
				});
				expect(mocks.requestLocalLock).toHaveBeenCalledWith(false);
			} finally {
				await rendered.unmount();
			}
		} finally {
			vi.useRealTimers();
		}
	});
});

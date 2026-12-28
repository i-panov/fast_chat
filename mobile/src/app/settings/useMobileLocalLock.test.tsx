import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderScreen } from "../../test/renderScreen.tsx";
import {
	noteMobileUserActivity,
	useMobileLocalLock,
} from "../hooks/useMobileLocalLock.ts";

const mocks = vi.hoisted(() => ({
	requestLocalLock: vi.fn(),
}));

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
			inactivityMs: 500,
			backgroundMs: null,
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

beforeEach(() => {
	vi.clearAllMocks();
});

describe("useMobileLocalLock inactivity", () => {
	it("locks after the configured inactivity interval and activity postpones it", async () => {
		vi.useFakeTimers();
		try {
			const rendered = await renderScreen(<Harness />);
			try {
				await act(async () => {
					await Promise.resolve();
					await Promise.resolve();
				});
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
});

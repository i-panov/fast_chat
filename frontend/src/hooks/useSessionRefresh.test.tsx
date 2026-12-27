import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StoredAccount } from "../utils/activeToken.ts";
import { refreshDue, useSessionRefresh } from "./useSessionRefresh.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

function storedAccount(expiresAtMs: number): StoredAccount {
	return {
		token: "current-token",
		user: { id: "user-1", nick: "alice" },
		email: "alice@example.com",
		expiresAt: new Date(expiresAtMs).toISOString(),
	};
}

afterEach(() => {
	vi.restoreAllMocks();
	Object.defineProperty(document, "visibilityState", {
		value: "visible",
		configurable: true,
	});
});

describe("refreshDue", () => {
	it("is due inside the refresh window", () => {
		expect(
			refreshDue(new Date(Date.now() + 30 * 60 * 1000).toISOString()),
		).toBe(true);
	});

	it("is not due for a fresh session", () => {
		expect(
			refreshDue(new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString()),
		).toBe(false);
	});

	it("is not due for an expired session", () => {
		expect(refreshDue(new Date(Date.now() - DAY_MS).toISOString())).toBe(false);
	});

	it("is not due for a malformed value", () => {
		expect(refreshDue("not-a-date")).toBe(false);
	});
});

describe("useSessionRefresh", () => {
	it("refreshes a session that is close to expiry", () => {
		const refresh = vi.fn().mockResolvedValue({
			token: "new-token",
			expiresAt: new Date(Date.now() + 7 * DAY_MS).toISOString(),
		});

		renderHook(() =>
			useSessionRefresh(storedAccount(Date.now() + 30 * 60 * 1000), refresh),
		);

		expect(refresh).toHaveBeenCalledWith("user-1", "current-token");
	});

	it("leaves a fresh session alone", () => {
		const refresh = vi.fn();

		renderHook(() =>
			useSessionRefresh(
				storedAccount(Date.now() + 6 * 60 * 60 * 1000),
				refresh,
			),
		);

		expect(refresh).not.toHaveBeenCalled();
	});

	it("rechecks when the tab becomes visible again", () => {
		const refresh = vi.fn().mockResolvedValue({
			token: "new-token",
			expiresAt: new Date(Date.now() + 7 * DAY_MS).toISOString(),
		});

		renderHook(() =>
			useSessionRefresh(storedAccount(Date.now() + 30 * 60 * 1000), refresh),
		);
		refresh.mockClear();

		act(() => {
			Object.defineProperty(document, "visibilityState", {
				value: "visible",
				configurable: true,
			});
			document.dispatchEvent(new Event("visibilitychange"));
		});

		expect(refresh).toHaveBeenCalledTimes(1);
	});

	it("ignores a failed refresh so the token is not dropped", async () => {
		const refresh = vi.fn().mockRejectedValue(new Error("network down"));

		renderHook(() =>
			useSessionRefresh(storedAccount(Date.now() + 30 * 60 * 1000), refresh),
		);
		await act(async () => {
			await Promise.resolve();
		});

		expect(refresh).toHaveBeenCalledTimes(1);
	});
});

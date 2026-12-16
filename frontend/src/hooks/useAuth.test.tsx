/* eslint-disable max-lines -- one suite covers the storage, rotation, hydration and profile-refresh lifecycle of the same provider. */
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { emitUnauthorized } from "../utils/authEvents.ts";

const navigate = vi.hoisted(() => vi.fn());

const api = vi.hoisted(() => ({
	getSessions: vi.fn(() =>
		Promise.resolve({ currentSessionId: "s1", sessions: [] }),
	),
	getMyProfile: vi.fn(
		(
			_token: string,
			_signal?: AbortSignal,
		): Promise<{
			user: { id: string; nick: string; online: boolean; isAdmin?: boolean };
		}> =>
			Promise.resolve({
				user: { id: "a:test", nick: "a", online: true },
			}),
	),
	refreshToken: vi.fn(),
	revokeSession: vi.fn(() => Promise.resolve()),
	logoutAllSessions: vi.fn(() => Promise.resolve({ status: "ok" })),
}));

vi.mock("@fastchat/shared/api", () => api);

vi.mock("../router.tsx", () => ({
	getRouter: () => ({ navigate }),
}));

const { AuthProvider, useAuth } = await import("./useAuth.tsx");

function wrapper({ children }: { children: ReactNode }) {
	return <AuthProvider>{children}</AuthProvider>;
}

function account(token: string, nick: string) {
	return {
		token,
		user: { id: `${nick}:test`, nick },
		email: `${nick}@example.com`,
		expiresAt: "2027-01-01T00:00:00Z",
	};
}

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	vi.clearAllMocks();
});

describe("useAuth", () => {
	it("throws outside the provider", () => {
		expect(() => renderHook(() => useAuth())).toThrow(
			"useAuth must be used within AuthProvider",
		);
	});

	it("starts empty and tolerates corrupted storage", () => {
		localStorage.setItem("accounts", "corrupted{");

		const { result } = renderHook(() => useAuth(), { wrapper });

		expect(result.current.accounts).toEqual([]);
		expect(result.current.activeAccount).toBeNull();
	});

	it("adds the first account and activates it", () => {
		const { result } = renderHook(() => useAuth(), { wrapper });

		act(() => {
			result.current.addAccount(
				"t1",
				{ id: "a:test", nick: "a" },
				"a@x",
				"2027",
			);
		});

		expect(result.current.accounts).toHaveLength(1);
		expect(result.current.activeAccount?.token).toBe("t1");
		expect(sessionStorage.getItem("activeToken")).toBe("t1");
		expect(localStorage.getItem("activeToken")).toBe("t1");
	});

	it("ignores duplicate tokens", () => {
		const { result } = renderHook(() => useAuth(), { wrapper });

		act(() => {
			result.current.addAccount(
				"t1",
				{ id: "a:test", nick: "a" },
				"a@x",
				"2027",
			);
			result.current.addAccount(
				"t1",
				{ id: "a:test", nick: "a" },
				"a@x",
				"2027",
			);
		});

		expect(result.current.accounts).toHaveLength(1);
	});

	it("switches between accounts", () => {
		const { result } = renderHook(() => useAuth(), { wrapper });

		act(() => {
			result.current.addAccount(
				"t1",
				{ id: "a:test", nick: "a" },
				"a@x",
				"2027",
			);
			result.current.addAccount(
				"t2",
				{ id: "b:test", nick: "b" },
				"b@x",
				"2027",
			);
		});
		expect(result.current.activeAccount?.token).toBe("t2");

		act(() => {
			result.current.switchAccount("t1");
		});

		expect(result.current.activeAccount?.token).toBe("t1");
		expect(sessionStorage.getItem("activeToken")).toBe("t1");
	});

	it("removing the active account falls through to the next", () => {
		const { result } = renderHook(() => useAuth(), { wrapper });

		act(() => {
			result.current.addAccount(
				"t1",
				{ id: "a:test", nick: "a" },
				"a@x",
				"2027",
			);
		});
		act(() => {
			result.current.addAccount(
				"t2",
				{ id: "b:test", nick: "b" },
				"b@x",
				"2027",
			);
		});
		act(() => {
			result.current.switchAccount("t1");
		});
		act(() => {
			result.current.removeAccount("t1");
		});

		expect(result.current.activeAccount?.token).toBe("t2");
		expect(navigate).not.toHaveBeenCalled();
	});

	it("removing the last account logs out to login", () => {
		const { result } = renderHook(() => useAuth(), { wrapper });

		act(() => {
			result.current.addAccount(
				"t1",
				{ id: "a:test", nick: "a" },
				"a@x",
				"2027",
			);
		});
		act(() => {
			result.current.removeAccount("t1");
		});

		expect(result.current.activeAccount).toBeNull();
		expect(navigate).toHaveBeenCalledWith({
			to: "/login",
			search: { add: undefined },
		});
	});

	it("removing an inactive account keeps the session", () => {
		const { result } = renderHook(() => useAuth(), { wrapper });

		act(() => {
			result.current.addAccount(
				"t1",
				{ id: "a:test", nick: "a" },
				"a@x",
				"2027",
			);
		});
		act(() => {
			result.current.addAccount(
				"t2",
				{ id: "b:test", nick: "b" },
				"b@x",
				"2027",
			);
		});
		act(() => {
			result.current.removeAccount("t2");
		});

		expect(result.current.activeAccount?.token).toBe("t1");
		expect(navigate).not.toHaveBeenCalled();
	});

	it("logout removes the active account", () => {
		const { result } = renderHook(() => useAuth(), { wrapper });

		act(() => {
			result.current.addAccount(
				"t1",
				{ id: "a:test", nick: "a" },
				"a@x",
				"2027",
			);
		});
		act(() => {
			result.current.logout();
		});

		expect(result.current.accounts).toEqual([]);
		expect(navigate).toHaveBeenCalledWith({
			to: "/login",
			search: { add: undefined },
		});
	});

	it("hydrates session metadata for a legacy account", async () => {
		localStorage.setItem("accounts", JSON.stringify([account("t1", "a")]));

		const { result } = renderHook(() => useAuth(), { wrapper });

		await waitFor(() => {
			expect(result.current.activeAccount?.sessionId).toBe("s1");
		});
		expect(result.current.activeAccount?.deviceId).toBeTruthy();
	});

	it("hydrates an account whose stored session id is empty", async () => {
		localStorage.setItem(
			"accounts",
			JSON.stringify([{ ...account("t1", "a"), sessionId: "" }]),
		);

		const { result } = renderHook(() => useAuth(), { wrapper });

		await waitFor(() => {
			expect(result.current.activeAccount?.sessionId).toBe("s1");
		});
	});

	it("refreshes the cached role and picks up a granted admin role", async () => {
		localStorage.setItem(
			"accounts",
			JSON.stringify([
				{
					...account("t1", "a"),
					user: { id: "a:test", nick: "a", isAdmin: false },
				},
			]),
		);
		api.getMyProfile.mockResolvedValueOnce({
			user: { id: "a:test", nick: "Alice", online: true, isAdmin: true },
		});

		const { result } = renderHook(() => useAuth(), { wrapper });

		await waitFor(() => {
			expect(result.current.activeAccount?.user.isAdmin).toBe(true);
		});
		expect(api.getMyProfile.mock.calls[0]?.[0]).toBe("t1");
		// The role refresh must not clobber a display name that another tab
		// may be updating at the same time.
		expect(result.current.activeAccount?.user.nick).toBe("a");
	});

	it("reports the profile refresh while it is in flight", async () => {
		localStorage.setItem("accounts", JSON.stringify([account("t1", "a")]));
		let resolveProfile!: (value: {
			user: { id: string; nick: string; online: boolean; isAdmin?: boolean };
		}) => void;
		api.getMyProfile.mockReturnValueOnce(
			new Promise<{
				user: { id: string; nick: string; online: boolean; isAdmin?: boolean };
			}>((resolve) => {
				resolveProfile = resolve;
			}),
		);

		const { result } = renderHook(() => useAuth(), { wrapper });

		await waitFor(() => {
			expect(api.getMyProfile).toHaveBeenCalled();
		});
		expect(result.current.profileRefreshing).toBe(true);

		resolveProfile({
			user: { id: "a:test", nick: "a", online: true, isAdmin: true },
		});
		await waitFor(() => {
			expect(result.current.profileRefreshing).toBe(false);
		});
	});

	it("clears a stale admin role when the server no longer reports it", async () => {
		localStorage.setItem(
			"accounts",
			JSON.stringify([
				{
					...account("t1", "a"),
					user: { id: "a:test", nick: "a", isAdmin: true },
				},
			]),
		);
		api.getMyProfile.mockResolvedValueOnce({
			user: { id: "a:test", nick: "a", online: true },
		});

		const { result } = renderHook(() => useAuth(), { wrapper });

		await waitFor(() => {
			expect(result.current.activeAccount?.user.isAdmin).toBe(false);
		});
	});

	it("keeps the cached admin role when the refresh fails", async () => {
		localStorage.setItem(
			"accounts",
			JSON.stringify([
				{
					...account("t1", "a"),
					user: { id: "a:test", nick: "a", isAdmin: true },
				},
			]),
		);
		api.getMyProfile.mockRejectedValueOnce(new Error("offline"));

		const { result } = renderHook(() => useAuth(), { wrapper });

		await waitFor(() => {
			expect(api.getMyProfile.mock.calls[0]?.[0]).toBe("t1");
		});
		await waitFor(() => {
			expect(result.current.profileRefreshing).toBe(false);
		});
		expect(result.current.activeAccount?.user.isAdmin).toBe(true);
	});

	it("refreshes the account token and activates the rotated one", async () => {
		localStorage.setItem("accounts", JSON.stringify([account("t1", "a")]));
		sessionStorage.setItem("activeToken", "t1");
		api.refreshToken.mockResolvedValue({
			token: "t2",
			expiresAt: "2028",
		});

		const { result } = renderHook(() => useAuth(), { wrapper });

		await act(async () => {
			const rotated = await result.current.refreshAccountToken("a:test", "t1");
			expect(rotated.token).toBe("t2");
		});

		expect(result.current.activeAccount?.token).toBe("t2");
		expect(sessionStorage.getItem("activeToken")).toBe("t2");
	});

	it("rotates tokens and follows the active session", () => {
		const { result } = renderHook(() => useAuth(), { wrapper });

		act(() => {
			result.current.addAccount(
				"t1",
				{ id: "a:test", nick: "a" },
				"a@x",
				"2027",
			);
			result.current.updateAccountToken("t1", "t2", "2028");
		});

		expect(result.current.activeAccount?.token).toBe("t2");
		expect(sessionStorage.getItem("activeToken")).toBe("t2");
		expect(localStorage.getItem("activeToken")).toBe("t2");
	});

	it("resolves the active token from the session first", () => {
		localStorage.setItem(
			"accounts",
			JSON.stringify([account("t1", "a"), account("t2", "b")]),
		);
		localStorage.setItem("activeToken", "t2");
		sessionStorage.setItem("activeToken", "t1");

		const { result } = renderHook(() => useAuth(), { wrapper });

		expect(result.current.activeAccount?.token).toBe("t1");
	});

	it("falls back to the last active token and persists the session", () => {
		localStorage.setItem(
			"accounts",
			JSON.stringify([account("t1", "a"), account("t2", "b")]),
		);
		localStorage.setItem("activeToken", "t2");

		const { result } = renderHook(() => useAuth(), { wrapper });

		expect(result.current.activeAccount?.token).toBe("t2");
		expect(sessionStorage.getItem("activeToken")).toBe("t2");
	});

	it("falls back to the first account", () => {
		localStorage.setItem("accounts", JSON.stringify([account("t1", "a")]));

		const { result } = renderHook(() => useAuth(), { wrapper });

		expect(result.current.activeAccount?.token).toBe("t1");
	});

	it("syncs accounts arriving from another tab", () => {
		const { result } = renderHook(() => useAuth(), { wrapper });
		expect(result.current.accounts).toEqual([]);

		act(() => {
			localStorage.setItem("accounts", JSON.stringify([account("t9", "z")]));
			window.dispatchEvent(new StorageEvent("storage", { key: "accounts" }));
		});

		expect(result.current.accounts.map((a) => a.token)).toEqual(["t9"]);
	});

	it("drops the account on an unauthorized event", () => {
		const { result } = renderHook(() => useAuth(), { wrapper });

		act(() => {
			result.current.addAccount(
				"t1",
				{ id: "a:test", nick: "a" },
				"a@x",
				"2027",
			);
		});

		act(() => {
			emitUnauthorized("t1");
		});

		expect(result.current.accounts).toEqual([]);
		expect(navigate).toHaveBeenCalledWith({
			to: "/login",
			search: { add: undefined },
		});
	});

	it("keeps the session when another account is unauthorized", () => {
		const { result } = renderHook(() => useAuth(), { wrapper });

		act(() => {
			result.current.addAccount(
				"t1",
				{ id: "a:test", nick: "a" },
				"a@x",
				"2027",
			);
		});
		act(() => {
			result.current.addAccount(
				"t2",
				{ id: "b:test", nick: "b" },
				"b@x",
				"2027",
			);
		});

		act(() => {
			emitUnauthorized("t2");
		});

		expect(result.current.activeAccount?.token).toBe("t1");
		expect(navigate).not.toHaveBeenCalled();
	});

	it("scrubs the last-active pointer when its account is removed", () => {
		const { result } = renderHook(() => useAuth(), { wrapper });

		act(() => {
			result.current.addAccount(
				"t1",
				{ id: "a:test", nick: "a" },
				"a@x",
				"2027",
			);
		});
		act(() => {
			result.current.addAccount(
				"t2",
				{ id: "b:test", nick: "b" },
				"b@x",
				"2027",
			);
		});
		expect(localStorage.getItem("activeToken")).toBe("t2");

		act(() => {
			result.current.removeAccount("t2");
		});

		expect(localStorage.getItem("activeToken")).toBeNull();
	});

	it("merges accounts arriving from another tab without dropping local ones", () => {
		const { result } = renderHook(() => useAuth(), { wrapper });

		act(() => {
			result.current.addAccount(
				"t1",
				{ id: "a:test", nick: "a" },
				"a@x",
				"2027",
			);
		});

		// Another tab wrote only its own account on top of an empty list.
		act(() => {
			localStorage.setItem("accounts", JSON.stringify([account("t9", "z")]));
			window.dispatchEvent(new StorageEvent("storage", { key: "accounts" }));
		});

		expect(result.current.accounts.map((a) => a.token).sort()).toEqual([
			"t1",
			"t9",
		]);
	});

	it("follows a logout made in another tab", () => {
		const { result } = renderHook(() => useAuth(), { wrapper });

		act(() => {
			result.current.addAccount(
				"t1",
				{ id: "a:test", nick: "a" },
				"a@x",
				"2027",
			);
		});
		act(() => {
			result.current.addAccount(
				"t2",
				{ id: "b:test", nick: "b" },
				"b@x",
				"2027",
			);
		});
		act(() => {
			result.current.switchAccount("t1");
		});
		expect(sessionStorage.getItem("activeToken")).toBe("t1");

		// Another tab signs the first account out: the shared list loses t1,
		// while this tab still holds its own per-tab token.
		act(() => {
			localStorage.setItem("accounts", JSON.stringify([account("t2", "b")]));
			window.dispatchEvent(new StorageEvent("storage", { key: "accounts" }));
		});

		expect(result.current.activeAccount?.token).toBe("t2");
		expect(sessionStorage.getItem("activeToken")).toBe("t2");
		expect(navigate).not.toHaveBeenCalled();
	});

	it("leaves its dead session for the login page when another tab logs out the last account", () => {
		const { result } = renderHook(() => useAuth(), { wrapper });

		act(() => {
			result.current.addAccount(
				"t1",
				{ id: "a:test", nick: "a" },
				"a@x",
				"2027",
			);
		});

		act(() => {
			localStorage.setItem("accounts", "[]");
			window.dispatchEvent(new StorageEvent("storage", { key: "accounts" }));
		});

		expect(result.current.activeAccount).toBeNull();
		expect(sessionStorage.getItem("activeToken")).toBeNull();
		expect(localStorage.getItem("activeToken")).toBeNull();
		expect(navigate).toHaveBeenCalledWith({
			to: "/login",
			search: { add: undefined },
		});
	});

	it("keeps the account when a 401 races a token rotation", () => {
		const { result } = renderHook(() => useAuth(), { wrapper });

		act(() => {
			result.current.addAccount(
				"t1",
				{ id: "a:test", nick: "a" },
				"a@x",
				"2027",
			);
			result.current.updateAccountToken("t1", "t2", "2028");
		});

		// A request with the rotated-away token answers 401 after the new
		// token is already stored: the account must survive.
		act(() => {
			emitUnauthorized("t1");
		});

		expect(result.current.activeAccount?.token).toBe("t2");
		expect(navigate).not.toHaveBeenCalled();
	});

	it("reports a failed logout-all after dropping the local account", async () => {
		api.logoutAllSessions.mockRejectedValueOnce(
			new Error("http 503: unavailable"),
		);
		const { result } = renderHook(() => useAuth(), { wrapper });

		act(() => {
			result.current.addAccount(
				"t1",
				{ id: "a:test", nick: "a" },
				"a@x",
				"2027",
			);
		});

		// The local session is gone either way, but the modal must not claim
		// that every other device was signed out when the request failed.
		await act(async () => {
			await expect(result.current.logoutAll()).rejects.toThrow("503");
		});

		expect(result.current.activeAccount).toBeNull();
		expect(api.logoutAllSessions).toHaveBeenCalledWith("t1");
	});
});

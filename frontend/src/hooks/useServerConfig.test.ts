import { renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode, StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fastchat/shared/api", () => ({
	getConfig: vi.fn(),
}));

const { getConfig } = await import("@fastchat/shared/api");
const { useServerConfig } = await import("./useServerConfig.ts");

function mockGetConfig() {
	return vi.mocked(getConfig);
}

function strictWrapper({ children }: { children: ReactNode }) {
	return createElement(StrictMode, null, children);
}

beforeEach(() => {
	vi.resetAllMocks();
});

describe("useServerConfig", () => {
	it("returns null without a token and never fetches", () => {
		const { result } = renderHook(() => useServerConfig(null));

		expect(result.current.config).toBeNull();
		expect(result.current.loaded).toBe(false);
		expect(mockGetConfig()).not.toHaveBeenCalled();
	});

	it("loads the config for a token", async () => {
		mockGetConfig().mockResolvedValueOnce({
			messageEditTTL: 60,
			messageDeleteTTL: 120,
		});

		const { result } = renderHook(() => useServerConfig("tok"));

		await waitFor(() => {
			expect(result.current.config).toEqual({
				messageEditTTL: 60,
				messageDeleteTTL: 120,
			});
			expect(result.current.loaded).toBe(true);
		});
	});

	it("stays null when the fetch fails", async () => {
		mockGetConfig().mockRejectedValueOnce(new Error("down"));

		const { result } = renderHook(() => useServerConfig("tok"));

		await waitFor(() => {
			expect(mockGetConfig()).toHaveBeenCalled();
		});
		// Let the rejection settle; the hook swallows it.
		await waitFor(() => {
			expect(result.current.config).toBeNull();
			expect(result.current.loaded).toBe(true);
		});
	});

	it("ignores a late response after the token is cleared", async () => {
		let resolve!: (cfg: {
			messageEditTTL: number;
			messageDeleteTTL: number;
		}) => void;
		mockGetConfig().mockReturnValueOnce(
			new Promise((res) => {
				resolve = res;
			}),
		);

		const initialProps: { token: string | null } = { token: "tok" };
		const { result, rerender } = renderHook(
			({ token }) => useServerConfig(token),
			{ initialProps },
		);

		rerender({ token: null });
		resolve({ messageEditTTL: 1, messageDeleteTTL: 2 });

		await waitFor(() => {
			expect(result.current.config).toBeNull();
		});
	});

	it("still loads under StrictMode's double mount", async () => {
		mockGetConfig().mockResolvedValue({
			messageEditTTL: 60,
			messageDeleteTTL: 120,
		});

		const { result } = renderHook(() => useServerConfig("tok"), {
			wrapper: strictWrapper,
		});

		await waitFor(() => {
			expect(result.current.config).toEqual({
				messageEditTTL: 60,
				messageDeleteTTL: 120,
			});
		});
	});

	it("retries when the token changes after a failure", async () => {
		mockGetConfig()
			.mockRejectedValueOnce(new Error("down"))
			.mockResolvedValueOnce({ messageEditTTL: 5, messageDeleteTTL: 6 });

		const { result, rerender } = renderHook(
			({ token }: { token: string }) => useServerConfig(token),
			{ initialProps: { token: "t1" } },
		);

		await waitFor(() => {
			expect(mockGetConfig()).toHaveBeenCalledTimes(1);
		});

		rerender({ token: "t2" });

		await waitFor(() => {
			expect(result.current.config).toEqual({
				messageEditTTL: 5,
				messageDeleteTTL: 6,
			});
		});
	});
});

describe("useServerConfig account switch", () => {
	it("does not serve the previous server's config for a new token", async () => {
		mockGetConfig().mockResolvedValueOnce({
			messageEditTTL: 60,
			messageDeleteTTL: 120,
			livekitEnabled: false,
		});

		const initialProps: { token: string | null } = { token: "first" };
		const { result, rerender } = renderHook(
			({ token }) => useServerConfig(token),
			{ initialProps },
		);

		await waitFor(() => {
			expect(result.current.loaded).toBe(true);
		});

		let resolve!: (cfg: {
			messageEditTTL: number;
			messageDeleteTTL: number;
			livekitEnabled?: boolean;
		}) => void;
		mockGetConfig().mockReturnValueOnce(
			new Promise((res) => {
				resolve = res;
			}),
		);

		rerender({ token: "second" });

		// The old config must not leak while the new request is in flight.
		expect(result.current.config).toBeNull();
		expect(result.current.loaded).toBe(false);

		resolve({
			messageEditTTL: 5,
			messageDeleteTTL: 6,
			livekitEnabled: true,
		});
		await waitFor(() => {
			expect(result.current.config).toEqual({
				messageEditTTL: 5,
				messageDeleteTTL: 6,
				livekitEnabled: true,
			});
			expect(result.current.loaded).toBe(true);
		});
	});
});

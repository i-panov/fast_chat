import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useMarkLoadedAsRead } from "./useMarkLoadedAsRead.ts";

// biome-ignore lint/security/noSecrets: the test suite name is not a credential
describe("useMarkLoadedAsRead", () => {
	it("marks loaded messages from others that are not read yet", () => {
		const mark = vi.fn();

		renderHook(() =>
			useMarkLoadedAsRead(
				[
					{ id: "own", fromId: "me" },
					{ id: "unread", fromId: "peer" },
					{ id: "read", fromId: "peer", deliveryStatus: "read" },
				],
				"me",
				mark,
			),
		);

		expect(mark).toHaveBeenCalledWith(["unread"]);
	});

	it("does nothing when the page has no incoming messages", () => {
		const mark = vi.fn();

		renderHook(() => useMarkLoadedAsRead([], "me", mark));

		expect(mark).not.toHaveBeenCalled();
	});
});

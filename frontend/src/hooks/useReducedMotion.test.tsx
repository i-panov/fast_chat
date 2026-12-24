import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useReducedMotion } from "./useReducedMotion.ts";

function mockMatchMedia(initial: boolean) {
	const listeners = new Set<(event: { matches: boolean }) => void>();
	const media = {
		matches: initial,
		addEventListener: (
			_type: string,
			listener: (event: { matches: boolean }) => void,
		) => {
			listeners.add(listener);
		},
		removeEventListener: (
			_type: string,
			listener: (event: { matches: boolean }) => void,
		) => {
			listeners.delete(listener);
		},
	};
	vi.stubGlobal(
		"matchMedia",
		vi.fn(() => media),
	);
	return {
		emit(matches: boolean) {
			media.matches = matches;
			for (const listener of listeners) listener({ matches });
		},
		listeners,
	};
}

describe("useReducedMotion", () => {
	it("reads the initial preference and follows media query changes", () => {
		const media = mockMatchMedia(false);
		const { result, unmount } = renderHook(() => useReducedMotion());
		expect(result.current).toBe(false);
		act(() => {
			media.emit(true);
		});
		expect(result.current).toBe(true);
		unmount();
		expect(media.listeners.size).toBe(0);
		vi.unstubAllGlobals();
	});
});

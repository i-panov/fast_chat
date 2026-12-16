import { afterEach, describe, expect, it, vi } from "vitest";
import { webNetwork } from "../network.ts";

const original = Object.getOwnPropertyDescriptor(navigator, "onLine");

afterEach(() => {
	Reflect.deleteProperty(navigator, "onLine");
	if (original !== undefined) {
		Object.defineProperty(navigator, "onLine", original);
	}
});

describe("web network adapter", () => {
	it("reads navigator.onLine dynamically", () => {
		Object.defineProperty(navigator, "onLine", {
			configurable: true,
			value: false,
		});
		expect(webNetwork.isOnline()).toBe(false);
		Object.defineProperty(navigator, "onLine", {
			configurable: true,
			value: true,
		});
		expect(webNetwork.isOnline()).toBe(true);
	});

	it("delivers the next online event once and supports unsubscribe", () => {
		const seen = vi.fn();
		const unsubscribe = webNetwork.onOnline(seen);
		window.dispatchEvent(new Event("online"));
		window.dispatchEvent(new Event("online"));
		expect(seen).toHaveBeenCalledTimes(1);

		const second = vi.fn();
		const off = webNetwork.onOnline(second);
		off?.();
		window.dispatchEvent(new Event("online"));
		expect(second).not.toHaveBeenCalled();
		unsubscribe?.();
	});
});

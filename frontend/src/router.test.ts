import { describe, expect, it } from "vitest";
import { router } from "./router.tsx";

describe("router", () => {
	it("keeps intent-preloaded route data fresh for 30 seconds", () => {
		expect(router.options.defaultPreload).toBe("intent");
		expect(router.options.defaultPreloadStaleTime).toBe(30_000);
	});
});

import { getStorage, resetShared } from "@fastchat/shared/runtime";
import { expect, it } from "vitest";

it("service-worker bootstrap configures shared storage", async () => {
	resetShared();
	await import("./swRuntime.ts");
	expect(getStorage().getActiveAccountKey()).toBeNull();
});

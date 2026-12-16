import {
	getFiles,
	getLocks,
	getStorage,
	resetShared,
} from "@fastchat/shared/runtime";
import { expect, it, vi } from "vitest";

it("service-worker bootstrap configures ports used by background outbox", async () => {
	resetShared();
	await import("../swRuntime.ts");
	expect(getStorage().getActiveAccountKey()).toBeNull();
	expect(typeof getFiles().createFile).toBe("function");
	expect(typeof getLocks().withLock).toBe("function");
	const { getNotifications } = await import("@fastchat/shared/runtime");
	expect(() => getNotifications().notify("chat.intentFailed")).not.toThrow();
	const { runBackgroundOutbox } = await import(
		"../../sync/outbox/backgroundOutbox.ts"
	);
	await expect(runBackgroundOutbox()).resolves.toBeUndefined();
});

it("service-worker bootstrap configures the API runtime too", async () => {
	vi.resetModules();
	await import("../swRuntime.ts");
	const { getApiConfig } = await import("@fastchat/shared/api/runtime");
	expect(getApiConfig().baseUrl).toBe("");
	expect(typeof getApiConfig().onUnauthorized).toBe("function");
});

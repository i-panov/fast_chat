import type { BackgroundSyncPort } from "@fastchat/shared/ports/platform";
import { runBackgroundOutbox } from "@fastchat/shared/sync/outbox/backgroundOutbox";
import { BackgroundTaskResult, registerTaskAsync } from "expo-background-task";
import * as TaskManager from "expo-task-manager";

export const BACKGROUND_OUTBOX_TASK = "fastchat-outbox";

async function runOutboxTask(): Promise<BackgroundTaskResult> {
	try {
		const { getMobilePlatform } = await import("./runtime.ts");
		await getMobilePlatform();
		await runBackgroundOutbox();
		return BackgroundTaskResult.Success;
	} catch {
		return BackgroundTaskResult.Failed;
	}
}

if (!TaskManager.isTaskDefined(BACKGROUND_OUTBOX_TASK)) {
	TaskManager.defineTask(BACKGROUND_OUTBOX_TASK, runOutboxTask);
}

// Headless tasks run without a mounted React tree: the task awaits the same
// cached platform bootstrap (SecureStore/SQLite/runtime ports), then lets the
// shared background outbox runner drain queued sends.
export const mobileBackgroundSync: BackgroundSyncPort = {
	register() {
		void registerTaskAsync(BACKGROUND_OUTBOX_TASK, {
			minimumInterval: 15,
		}).catch(() => undefined);
	},
};

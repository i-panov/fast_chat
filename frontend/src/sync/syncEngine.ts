// Compatibility entry point: core logic lives in @fastchat/shared; the web
// host installs browser-only wakeup triggers around it.
import {
	registerBackgroundSync,
	scheduleSync,
} from "@fastchat/shared/sync/syncEngine";
import { installWebSyncTriggers } from "../platform/syncTriggers.ts";

export * from "@fastchat/shared/sync/syncEngine";

installWebSyncTriggers(scheduleSync, registerBackgroundSync);

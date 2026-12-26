import { configureShared } from "@fastchat/shared/runtime";
import "./apiRuntime.ts";
import { webCrypto } from "./crypto.ts";
import { webFiles } from "./files.ts";
import { webLocks } from "./locks.ts";
import { webStorage } from "./storage.ts";

// Minimal port wiring for the service worker entry. Background outbox reads
// tombstones through the storage port, stages uploads via files and takes the
// sync lock; notifications are a no-op because a worker has no UI surface.
configureShared({
	crypto: webCrypto,
	storage: webStorage,
	files: webFiles,
	locks: webLocks,
	notifications: { notify() {}, notifyOfflineHistoryOnce() {} },
});

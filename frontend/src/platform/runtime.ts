import { configureShared } from "@fastchat/shared/runtime";
import {
	dropReplacedLocalFileUrls,
	releaseLocalFileUrls,
} from "../db/localFileUrls.ts";
import { dropDecryptedFiles } from "../db/messagesRepo.ts";
import { notify } from "../db/notify.ts";
import { webTranslator } from "../i18nBridge.ts";
import { webAuthStorage } from "./authStorage.ts";
import { webBackgroundSync } from "./backgroundSync.ts";
import { webCrypto } from "./crypto.ts";
import { webEvents } from "./events.ts";
import { webFiles } from "./files.ts";
import { webLocks } from "./locks.ts";
import { webNetwork } from "./network.ts";
import { webNotifications } from "./notifications.ts";
import { webStorage } from "./storage.ts";
import "./apiRuntime.ts";

// The web host's single place where shared ports are wired to browser
// implementations. Mobile will have its own equivalent module. Platform-only
// modules (passkey, decrypted file cache) are loaded lazily so importing the
// runtime does not preload the E2EE graph before tests install their mocks.
configureShared({
	crypto: webCrypto,
	events: webEvents,
	locks: webLocks,
	storage: webStorage,
	changes: { notify },
	session: {
		getActiveToken() {
			try {
				return Promise.resolve(
					sessionStorage.getItem("activeToken") ??
						localStorage.getItem("activeToken"),
				);
			} catch {
				return Promise.resolve(null);
			}
		},
	},
	fileCache: {
		async clearDecryptedFileCache(accountKey) {
			const { clearDecryptedFileCache } = await import("../e2ee/fileCache.ts");
			return clearDecryptedFileCache(accountKey);
		},
	},
	fileLifecycle: {
		dropReplacedLocalFileUrls,
		releaseLocalFileUrls,
		dropDecryptedFiles,
	},
	notifications: webNotifications,
	translator: webTranslator,
	files: webFiles,
	network: webNetwork,
	backgroundSync: webBackgroundSync,
	authStorage: webAuthStorage,
	passkey: {
		async hasPasskeyLock(scope) {
			const { hasPasskeyLock } = await import("../e2ee/passkeyLock.ts");
			return hasPasskeyLock(scope);
		},
	},
});

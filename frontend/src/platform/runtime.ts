import { configureShared } from "@fastchat/shared/runtime";
import { notify } from "../db/notify.ts";
import { webCrypto } from "./crypto.ts";
import { webEvents } from "./events.ts";
import { webLocks } from "./locks.ts";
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
	passkey: {
		async hasPasskeyLock(scope) {
			const { hasPasskeyLock } = await import("../e2ee/passkeyLock.ts");
			return hasPasskeyLock(scope);
		},
	},
});

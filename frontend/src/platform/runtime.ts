import { configureShared } from "@fastchat/shared/runtime";
import {
	dropReplacedLocalFileUrls,
	releaseLocalFileUrls,
} from "../db/localFileUrls.ts";
import { dropDecryptedFiles } from "../db/messagesRepo.ts";
import { notify } from "../db/notify.ts";
import {
	cacheDecryptedFile,
	clearDecryptedFileCache,
	decryptedHashCacheKey,
	rememberDecryptedUrl,
} from "../e2ee/fileCache.ts";
import { webTranslator } from "../i18nBridge.ts";
import { webAuthStorage } from "./authStorage.ts";
import { webBackgroundSync } from "./backgroundSync.ts";
import { webCrypto } from "./crypto.ts";
import { withFileCryptoOffload } from "./cryptoOffload.ts";
import { webEvents } from "./events.ts";
import { webFiles } from "./files.ts";
import { webLocks } from "./locks.ts";
import { webNetwork } from "./network.ts";
import { webNotifications } from "./notifications.ts";
import { webPush } from "./push.ts";
import { webSse } from "./sse.ts";
import { webStorage } from "./storage.ts";
import "./apiRuntime.ts";

// The web host's single place where shared ports are wired to browser
// implementations. Mobile will have its own equivalent module. The passkey
// implementation is loaded lazily so importing the runtime does not preload it
// before tests install their mocks; the file cache is wired statically because
// shared attachment/preview code depends on it.
configureShared({
	crypto: withFileCryptoOffload(webCrypto),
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
		clearDecryptedFileCache,
		rememberDecryptedUrl,
		cacheDecryptedFile,
		decryptedHashCacheKey,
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
	sse: webSse,
	push: webPush,
	backgroundSync: webBackgroundSync,
	authStorage: webAuthStorage,
	passkey: {
		async hasPasskeyLock(scope) {
			const { hasPasskeyLock } = await import("../e2ee/passkeyLock.ts");
			return hasPasskeyLock(scope);
		},
	},
});

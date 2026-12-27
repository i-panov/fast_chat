import { configureApi } from "@fastchat/shared/api/runtime";
import type { CryptoPort } from "@fastchat/shared/ports/crypto";
import type { EventsPort } from "@fastchat/shared/ports/events";
import type { LocksPort } from "@fastchat/shared/ports/locks";
import type {
	FileCachePort,
	FilesPort,
	NetworkPort,
	PasskeyPort,
	PushPort,
	SseTransportPort,
	TranslatorPort,
} from "@fastchat/shared/ports/platform";
import type { ChangesPort, SessionPort } from "@fastchat/shared/ports/storage";
import { configureShared } from "@fastchat/shared/runtime";
import { Alert } from "react-native";
import {
	createNativeAuthStorage,
	type NativeAuthStorage,
	type SecureValueStore,
} from "./authStorage.ts";
import { mobileBackgroundSync } from "./backgroundSync.ts";
import { mobileCrypto } from "./crypto.ts";
import { createMobileEvents } from "./events.ts";
import { expoSecureValueStore } from "./expoSecureStore.ts";
import { expoDatabaseProvider } from "./expoSqlite.ts";
import { createMobileFileCache } from "./fileCache.ts";
import { createMobileFileLifecycle } from "./fileLifecycle.ts";
import { mobileFiles } from "./files.ts";
import {
	ensureMessageChannel,
	ensureNotificationHandler,
	presentLocalNotification,
} from "./localNotifications.ts";
import { createMobileLocks } from "./locks.ts";
import { createMetaCipher } from "./metaCipher.ts";
import { netInfoSource } from "./netInfoSource.ts";
import { createMobileNetwork, type MobileNetworkPort } from "./network.ts";
import {
	createMobileNotifications,
	setMobileNotificationPresenter,
} from "./notifications.ts";
import { createUnifiedPushPort, refreshPushPermission } from "./push.ts";
import { getCachedServerAddress } from "./serverAddress.ts";
import {
	createSqliteStorage,
	type MobileStorage,
	type SqliteDatabaseProvider,
} from "./sqliteStorage.ts";
import { createFetchSseTransport } from "./sse.ts";
import { createMobileTranslator } from "./translator.ts";

export interface MobilePlatformOptions {
	baseUrl?: string;
	databaseProvider?: SqliteDatabaseProvider;
	secureStore?: SecureValueStore;
	crypto?: CryptoPort;
	network?: NetworkPort;
	sse?: SseTransportPort;
	push?: PushPort;
	translator?: TranslatorPort;
	locale?: string;
	messages?: Record<string, string>;
}

export interface MobilePlatform {
	storage: MobileStorage;
	authStorage: NativeAuthStorage;
	files: FilesPort;
	fileCache: FileCachePort;
	network: NetworkPort;
	sse: SseTransportPort;
	push: PushPort;
	crypto: CryptoPort;
	events: EventsPort;
	locks: LocksPort;
	translator: TranslatorPort;
	changes: ChangesPort;
	baseUrl: string;
	subscribeChanges(listener: () => void): () => void;
}

export function resolveMobileBaseUrl(
	options: MobilePlatformOptions = {},
): string {
	// No baked-in default: the user enters the server address on first
	// launch (see serverAddress.ts). Tests inject baseUrl explicitly.
	if (options.baseUrl !== undefined && options.baseUrl !== "") {
		return options.baseUrl;
	}
	return getCachedServerAddress() ?? "";
}

// One entry point wires every native port into @fastchat/shared. It mirrors
// frontend/src/platform/runtime.ts and is awaited before the first screen
// renders so the synchronous auth/storage ports have their SecureStore mirror.
export async function createMobilePlatform(
	options: MobilePlatformOptions = {},
): Promise<MobilePlatform> {
	const translator =
		options.translator ??
		createMobileTranslator(options.locale, options.messages);
	ensureNotificationHandler();
	void ensureMessageChannel();
	void refreshPushPermission();
	setMobileNotificationPresenter((message) => {
		void presentLocalNotification({ title: "Fast Chat", body: message }).then(
			(id) => {
				if (id === null) Alert.alert("Fast Chat", message);
			},
		);
	});
	const notifications = createMobileNotifications(translator);
	const authStorage = createNativeAuthStorage(
		options.secureStore ?? expoSecureValueStore,
	);
	await authStorage.load();

	const files = mobileFiles;
	const fileCache = createMobileFileCache(files);
	const fileLifecycle = createMobileFileLifecycle(files, fileCache);
	const changeListeners = new Set<() => void>();
	const notifyChange = () => {
		for (const listener of changeListeners) listener();
	};
	const changes: ChangesPort = { notify: notifyChange };
	const storage = createSqliteStorage(
		options.databaseProvider ?? expoDatabaseProvider,
		{
			onChange: notifyChange,
			releaseFiles: (filesList) =>
				fileLifecycle.releaseLocalFileUrls(filesList),
			dropReplacedFiles: (previous, next) =>
				fileLifecycle.dropReplacedLocalFileUrls(previous, next),
			dropDecryptedFiles: (filesList) =>
				fileLifecycle.dropDecryptedFiles(filesList),
			backgroundTokenStore: options.secureStore ?? expoSecureValueStore,
			metaCipher: createMetaCipher(options.secureStore ?? expoSecureValueStore),
		},
	);
	const network = options.network ?? createMobileNetwork(netInfoSource);
	const refreshable = network as Partial<MobileNetworkPort>;
	if (typeof refreshable.refresh === "function") {
		try {
			await refreshable.refresh();
		} catch {
			// Keep the conservative offline default until NetInfo reports.
		}
	}
	const crypto = options.crypto ?? mobileCrypto;
	const events = createMobileEvents(`mobile-${crypto.randomUUID()}`);
	const locks = createMobileLocks();
	const sse = options.sse ?? createFetchSseTransport();
	const push = options.push ?? createUnifiedPushPort();
	const translatorPort = translator;
	const passkey: PasskeyPort = {
		async hasPasskeyLock(scope) {
			try {
				const stored = await storage.meta.getFor(scope, "e2ee.passkeyLock");
				return typeof stored === "string" && stored.length > 0;
			} catch {
				return false;
			}
		},
	};
	const session: SessionPort = {
		getActiveToken() {
			return Promise.resolve(
				authStorage.readSessionToken() ?? authStorage.readLastActiveToken(),
			);
		},
	};
	const backgroundSync = mobileBackgroundSync;

	const baseUrl = resolveMobileBaseUrl(options);
	configureApi({ baseUrl });
	configureShared({
		crypto,
		events,
		locks,
		storage,
		changes,
		session,
		fileCache,
		passkey,
		fileLifecycle,
		notifications,
		translator: translatorPort,
		files,
		network,
		sse,
		push,
		backgroundSync,
		authStorage,
	});

	backgroundSync.register();

	return {
		storage,
		authStorage,
		baseUrl,
		files,
		fileCache,
		network,
		sse,
		push,
		crypto,
		events,
		locks,
		translator: translatorPort,
		changes,
		subscribeChanges(listener) {
			changeListeners.add(listener);
			return () => changeListeners.delete(listener);
		},
	};
}

let cachedPlatform: Promise<MobilePlatform> | null = null;

// Singleton used by UI and headless background tasks. Tests can call
// createMobilePlatform() directly with injected adapters.
export function getMobilePlatform(
	options: MobilePlatformOptions = {},
): Promise<MobilePlatform> {
	if (cachedPlatform === null) cachedPlatform = createMobilePlatform(options);
	return cachedPlatform;
}

// After the user saves a (new) server address the cached platform must be
// rebuilt so configureApi picks up the new baseUrl.
export function resetMobilePlatformCache(): void {
	cachedPlatform = null;
}

// Test hook: forget the singleton without touching the real cache in prod paths.
export function resetMobilePlatformForTests(): void {
	resetMobilePlatformCache();
}

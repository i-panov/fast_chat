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
import { Alert, Platform } from "react-native";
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
import { netInfoSource } from "./netInfoSource.ts";
import { createMobileNetwork } from "./network.ts";
import {
	createMobileNotifications,
	setMobileNotificationPresenter,
} from "./notifications.ts";
import { createUnifiedPushPort, refreshPushPermission } from "./push.ts";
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
	subscribeChanges(listener: () => void): () => void;
}

function expoPublicApiUrl(): string | undefined {
	const runtime = globalThis as {
		process?: { env?: Record<string, string | undefined> };
	};
	const value = runtime.process?.env?.EXPO_PUBLIC_API_URL;
	return typeof value === "string" && value !== "" ? value : undefined;
}

export function defaultMobileBaseUrl(): string {
	const configured = expoPublicApiUrl();
	if (configured !== undefined) return configured;
	return Platform.OS === "android"
		? "http://10.0.2.2:8080"
		: "http://localhost:8080";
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
		},
	);
	const network = options.network ?? createMobileNetwork(netInfoSource);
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

	configureApi({ baseUrl: options.baseUrl ?? defaultMobileBaseUrl() });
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

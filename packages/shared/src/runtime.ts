import type { CryptoPort } from "./ports/crypto.ts";
import type { EventsPort } from "./ports/events.ts";
import type { LocksPort } from "./ports/locks.ts";
import type {
	AuthStoragePort,
	BackgroundSyncPort,
	FileCachePort,
	FileLifecyclePort,
	FilesPort,
	NetworkPort,
	NotificationsPort,
	PasskeyPort,
	PushPort,
	SseTransportPort,
	TranslatorPort,
} from "./ports/platform.ts";
import type { ChangesPort, SessionPort, StoragePort } from "./ports/storage.ts";

// Hosts configure the platform adapters once at startup (web: IndexedDB +
// libsodium; native: SQLite + JSI libsodium). Shared modules never import a
// platform implementation directly. Tests configure in-memory or real web
// adapters as needed.
export interface SharedRuntimeConfig {
	crypto: CryptoPort;
	events: EventsPort;
	locks: LocksPort;
	storage: StoragePort;
	changes: ChangesPort;
	session: SessionPort;
	fileCache: FileCachePort;
	passkey: PasskeyPort;
	fileLifecycle: FileLifecyclePort;
	notifications: NotificationsPort;
	translator: TranslatorPort;
	files: FilesPort;
	network: NetworkPort;
	sse: SseTransportPort;
	push: PushPort;
	backgroundSync: BackgroundSyncPort;
	authStorage: AuthStoragePort;
}

export type PortName = keyof SharedRuntimeConfig;

let current: Partial<SharedRuntimeConfig> = {};

export function configureShared(partial: Partial<SharedRuntimeConfig>): void {
	current = { ...current, ...partial };
}

export function resetShared(): void {
	current = {};
}

function requirePort<K extends PortName>(key: K): SharedRuntimeConfig[K] {
	const value = current[key];
	if (value === undefined) {
		throw new Error(`@fastchat/shared: ${String(key)} port is not configured`);
	}
	return value;
}

export function getCrypto(): CryptoPort {
	return requirePort("crypto");
}

export function getEvents(): EventsPort {
	return requirePort("events");
}

export function getLocks(): LocksPort {
	return requirePort("locks");
}

export function getStorage(): StoragePort {
	return requirePort("storage");
}

export function getChanges(): ChangesPort {
	return requirePort("changes");
}

export function getSession(): SessionPort {
	return requirePort("session");
}

export function getFileCache(): FileCachePort {
	return requirePort("fileCache");
}

export function getPasskey(): PasskeyPort {
	return requirePort("passkey");
}

export function getAuthStorage(): AuthStoragePort {
	return requirePort("authStorage");
}

export function getFileLifecycle(): FileLifecyclePort {
	return requirePort("fileLifecycle");
}

export function getNotifications(): NotificationsPort {
	return requirePort("notifications");
}

export function getTranslator(): TranslatorPort {
	return requirePort("translator");
}

export function getFiles(): FilesPort {
	return requirePort("files");
}

export function getNetwork(): NetworkPort {
	return requirePort("network");
}

export function getSse(): SseTransportPort {
	return requirePort("sse");
}

export function getPush(): PushPort {
	return requirePort("push");
}

export function getBackgroundSync(): BackgroundSyncPort {
	return requirePort("backgroundSync");
}

export function hasPort<K extends PortName>(key: K): boolean {
	return current[key] !== undefined;
}

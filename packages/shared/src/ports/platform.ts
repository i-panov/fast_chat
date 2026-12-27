export interface FileCachePort {
	/** Drop decrypted attachment bytes for an account (null = pre-account DB). */
	clearDecryptedFileCache(accountKey: string | null): Promise<void>;
	rememberDecryptedUrl(cacheKey: string, blob: Blob): void;
	cacheDecryptedFile(
		cacheKey: string,
		blob: Blob,
		accountKey: string | null,
	): Promise<void>;
	decryptedHashCacheKey(fileHash: string, fileKey: { key: string }): string;
}

export interface PasskeyPort {
	hasPasskeyLock(scope: string): Promise<boolean>;
}

import type { FileInfo } from "../types/api.ts";

export interface FileLifecyclePort {
	dropReplacedLocalFileUrls(
		previous: FileInfo[] | undefined,
		next: FileInfo[] | undefined,
	): void;
	releaseLocalFileUrls(files: FileInfo[] | undefined): void;
	dropDecryptedFiles(files: FileInfo[] | undefined): Promise<void>;
}

export interface NotificationsPort {
	/** Translate a notification key with optional params and show it. */
	notify(key: string, options?: Record<string, unknown>): void;
	/** Show a translated hint at most once for the given conversation key. */
	notifyOfflineHistoryOnce(key: string, message: string): void;
}

export interface FilesPort {
	createFile(blob: Blob, name: string, mimeType: string): File;
	createObjectUrl(blob: Blob): string;
	revokeObjectUrl(url: string): void;
}

export interface NetworkPort {
	isOnline(): boolean;
	/** Returns null when the host has no online-event subscription. */
	onOnline(listener: () => void): (() => void) | null;
	/** Subscribe to every online/offline transition. */
	onStatusChange(listener: () => void): (() => void) | null;
}

export interface SseSocket {
	addEventListener(event: string, handler: (data: string) => void): void;
	onOpen(handler: () => void): void;
	onError(handler: () => void): void;
	isClosed(): boolean;
	isConnecting(): boolean;
	close(): void;
}

export interface SseTransportPort {
	connect(url: string): SseSocket;
}

export type PushPermission = "default" | "denied" | "granted";

export interface PushPort {
	/** Subscription protocol; defaults to standard Web Push. */
	readonly mode?: "webpush" | "unifiedpush";
	isAvailable(): boolean;
	permission(): PushPermission;
	requestPermission(): Promise<PushPermission>;
	getSubscriptionJSON(): Promise<unknown>;
	subscribe(applicationServerKey: Uint8Array): Promise<unknown>;
	unsubscribe(): Promise<void>;
	/** Per-subscription HMAC secret used by the server to sign push payloads. */
	getPayloadSecret?(): Promise<string | undefined>;
}

export interface BackgroundSyncPort {
	register(): void;
}

export interface AuthStoragePort {
	readAccounts(): import("../types/session.ts").StoredAccount[];
	writeAccounts(accounts: import("../types/session.ts").StoredAccount[]): void;
	readSessionToken(): string | null;
	writeActiveToken(token: string): void;
	removeActiveToken(): void;
	readLastActiveToken(): string | null;
	writeLastActiveToken(token: string): void;
	removeLastActiveToken(): void;
}

export interface TranslatorPort {
	translate(key: string, options?: Record<string, unknown>): string;
	/** Interface locale (e.g. "en", "ru"); defaults to "en" when absent. */
	currentLocale?(): string;
}

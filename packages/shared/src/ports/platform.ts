export interface FileCachePort {
	/** Drop decrypted attachment bytes for an account (null = pre-account DB). */
	clearDecryptedFileCache(accountKey: string | null): Promise<void>;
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
}

export interface FilesPort {
	createFile(blob: Blob, name: string, mimeType: string): File;
}

export interface NetworkPort {
	isOnline(): boolean;
	/** Returns null when the host has no online-event subscription. */
	onOnline(listener: () => void): (() => void) | null;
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
}

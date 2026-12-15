export interface FileCachePort {
	/** Drop decrypted attachment bytes for an account (null = pre-account DB). */
	clearDecryptedFileCache(accountKey: string | null): Promise<void>;
}

export interface PasskeyPort {
	hasPasskeyLock(scope: string): Promise<boolean>;
}

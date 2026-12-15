export interface MetaRepoPort {
	get(key: string): Promise<unknown>;
	getFor(accountKey: string, key: string): Promise<unknown>;
	set(key: string, value: unknown): Promise<void>;
	setNoNotify(key: string, value: unknown): Promise<void>;
	setNoNotifyFor(
		accountKey: string,
		key: string,
		value: unknown,
	): Promise<void>;
	deleteManyFor(accountKey: string, keys: string[]): Promise<void>;
}

export interface StoragePort {
	readonly meta: MetaRepoPort;
	/** Account key whose database is currently active (null before login). */
	getActiveAccountKey(): string | null;
}

export interface ChangesPort {
	/** Wake live queries after a local write (no-op for the port itself). */
	notify(): void;
}

export interface SessionPort {
	/** Token for the active account, used by background/async key checks. */
	getActiveToken(): Promise<string | null>;
}

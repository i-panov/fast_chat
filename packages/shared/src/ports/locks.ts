export interface LocksPort {
	/** Serialize key operations across tabs/contexts when the host supports it. */
	withLock<T>(name: string, callback: () => Promise<T>): Promise<T>;
	hasNativeLocks(): boolean;
}

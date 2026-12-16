import type { MetaRepoPort } from "./ports/storage.ts";
import { getStorage } from "./runtime.ts";

// Facades keep the call sites identical to the old web repositories while
// the actual implementation is supplied by the host through the runtime.
export const metaRepo: MetaRepoPort = {
	get: (key) => getStorage().meta.get(key),
	getFor: (accountKey, key) => getStorage().meta.getFor(accountKey, key),
	set: (key, value) => getStorage().meta.set(key, value),
	setNoNotify: (key, value) => getStorage().meta.setNoNotify(key, value),
	setNoNotifyFor: (accountKey, key, value) =>
		getStorage().meta.setNoNotifyFor(accountKey, key, value),
	deleteManyFor: (accountKey, keys) =>
		getStorage().meta.deleteManyFor(accountKey, keys),
	getLastSyncedAt: () => getStorage().meta.getLastSyncedAt(),
	setLastSyncedAt: (value) => getStorage().meta.setLastSyncedAt(value),
};

export function getActiveAccountKey(): string | null {
	return getStorage().getActiveAccountKey();
}

export function setActiveAccountKey(key: string | null): void {
	getStorage().setActiveAccountKey(key);
}

export function readBackgroundSession() {
	return getStorage().readBackgroundSession();
}

export function clearBackgroundSession(): Promise<void> {
	return getStorage().clearBackgroundSession();
}

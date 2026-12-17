import type { AuthStoragePort } from "@fastchat/shared/ports/platform";
import {
	SESSION_ACCOUNTS_KEY,
	SESSION_ACTIVE_TOKEN_KEY,
	type StoredAccount,
} from "@fastchat/shared/types/session";

const SECURE_PREFIX = "fastchat.";
const LAST_ACTIVE_TOKEN_KEY = "fastchat.lastActiveToken";

export interface SecureValueStore {
	getItem(key: string): Promise<string | null>;
	setItem(key: string, value: string): Promise<void>;
	deleteItem(key: string): Promise<void>;
}

export interface NativeAuthStorage extends AuthStoragePort {
	/** Hydrate the synchronous port from SecureStore; call before configuring shared. */
	load(): Promise<void>;
	/** Await every pending SecureStore write (used by shutdown/tests). */
	flush(): Promise<void>;
}

function parseAccounts(raw: string | null): StoredAccount[] {
	if (raw === null) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter(
			(entry): entry is StoredAccount =>
				typeof entry === "object" &&
				entry !== null &&
				typeof (entry as StoredAccount).token === "string",
		);
	} catch {
		return [];
	}
}

// SecureStore is async, while AuthStoragePort must answer synchronously on
// first render. The adapter loads a snapshot at startup and treats SecureStore
// as the durable write-behind store for the in-memory mirror.
export function createNativeAuthStorage(
	store: SecureValueStore,
): NativeAuthStorage {
	let accounts: StoredAccount[] = [];
	let sessionToken: string | null = null;
	let lastActiveToken: string | null = null;
	const pending = new Set<Promise<void>>();

	function persist(task: Promise<void>): void {
		const tracked = task.catch(() => {
			console.warn("secure auth storage write failed");
		});
		pending.add(tracked);
		void tracked.finally(() => pending.delete(tracked));
	}

	const port: NativeAuthStorage = {
		async load() {
			const [rawAccounts, rawSession, rawLast] = await Promise.all([
				store.getItem(SECURE_PREFIX + SESSION_ACCOUNTS_KEY),
				store.getItem(SECURE_PREFIX + SESSION_ACTIVE_TOKEN_KEY),
				store.getItem(LAST_ACTIVE_TOKEN_KEY),
			]);
			accounts = parseAccounts(rawAccounts);
			sessionToken = rawSession;
			lastActiveToken = rawLast;
		},
		async flush() {
			await Promise.all([...pending]);
		},
		readAccounts() {
			return accounts;
		},
		writeAccounts(next) {
			accounts = next;
			persist(
				store.setItem(
					SECURE_PREFIX + SESSION_ACCOUNTS_KEY,
					JSON.stringify(next),
				),
			);
		},
		readSessionToken() {
			return sessionToken;
		},
		writeActiveToken(token) {
			sessionToken = token;
			persist(store.setItem(SECURE_PREFIX + SESSION_ACTIVE_TOKEN_KEY, token));
		},
		removeActiveToken() {
			sessionToken = null;
			persist(store.deleteItem(SECURE_PREFIX + SESSION_ACTIVE_TOKEN_KEY));
		},
		readLastActiveToken() {
			return lastActiveToken;
		},
		writeLastActiveToken(token) {
			lastActiveToken = token;
			persist(store.setItem(LAST_ACTIVE_TOKEN_KEY, token));
		},
		removeLastActiveToken() {
			lastActiveToken = null;
			persist(store.deleteItem(LAST_ACTIVE_TOKEN_KEY));
		},
	};
	return port;
}

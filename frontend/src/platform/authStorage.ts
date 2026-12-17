import type { AuthStoragePort } from "@fastchat/shared/ports/platform";
import {
	SESSION_ACCOUNTS_KEY,
	SESSION_ACTIVE_TOKEN_KEY,
	type StoredAccount,
} from "@fastchat/shared/types/session";

const STORAGE_UNAVAILABLE = "account storage is unavailable";

function safeGet(storage: () => Storage, key: string): string | null {
	try {
		return storage().getItem(key);
	} catch {
		return null;
	}
}

function safeSet(storage: () => Storage, key: string, value: string): void {
	try {
		storage().setItem(key, value);
	} catch {
		console.warn(STORAGE_UNAVAILABLE);
	}
}

function safeRemove(storage: () => Storage, key: string): void {
	try {
		storage().removeItem(key);
	} catch {
		// storage may be blocked
	}
}

// Web auth storage: account list in localStorage, per-tab token in
// sessionStorage, last active token mirrored in localStorage for restarts.
export const webAuthStorage: AuthStoragePort = {
	readAccounts() {
		const raw = safeGet(() => localStorage, SESSION_ACCOUNTS_KEY);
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
	},
	writeAccounts(accounts) {
		try {
			localStorage.setItem(SESSION_ACCOUNTS_KEY, JSON.stringify(accounts));
		} catch {
			console.warn(STORAGE_UNAVAILABLE);
		}
	},
	readSessionToken() {
		return safeGet(() => sessionStorage, SESSION_ACTIVE_TOKEN_KEY);
	},
	writeActiveToken(token) {
		safeSet(() => sessionStorage, SESSION_ACTIVE_TOKEN_KEY, token);
	},
	removeActiveToken() {
		safeRemove(() => sessionStorage, SESSION_ACTIVE_TOKEN_KEY);
	},
	readLastActiveToken() {
		return safeGet(() => localStorage, SESSION_ACTIVE_TOKEN_KEY);
	},
	writeLastActiveToken(token) {
		safeSet(() => localStorage, SESSION_ACTIVE_TOKEN_KEY, token);
	},
	removeLastActiveToken() {
		safeRemove(() => localStorage, SESSION_ACTIVE_TOKEN_KEY);
	},
};

import { getAuthStorage } from "../runtime.ts";
import { SESSION_ACCOUNTS_KEY, type StoredAccount } from "../types/session.ts";

export type { StoredAccount, StoredUser } from "../types/session.ts";

export const ACCOUNTS_KEY = SESSION_ACCOUNTS_KEY;

export function readAccounts(): StoredAccount[] {
	const accounts = getAuthStorage().readAccounts();
	return accounts.filter(
		(entry) =>
			typeof entry === "object" &&
			entry !== null &&
			typeof entry.token === "string",
	);
}

export function writeAccounts(accounts: StoredAccount[]): void {
	getAuthStorage().writeAccounts(accounts);
}

export function readSessionToken(): string | null {
	return getAuthStorage().readSessionToken();
}

export function writeActiveToken(token: string): void {
	getAuthStorage().writeActiveToken(token);
}

export function removeActiveToken(): void {
	getAuthStorage().removeActiveToken();
}

export function readLastActiveToken(): string | null {
	return getAuthStorage().readLastActiveToken();
}

export function writeLastActiveToken(token: string): void {
	getAuthStorage().writeLastActiveToken(token);
}

export function removeLastActiveToken(): void {
	getAuthStorage().removeLastActiveToken();
}

// readActiveToken returns the token this tab should use right now: the
// per-tab token when its account still exists, otherwise the last active or
// the first stored account.
export function readActiveToken(): string | null {
	const accounts = readAccounts();
	const session = readSessionToken();
	if (accounts.length === 0) {
		if (session !== null) removeActiveToken();
		return null;
	}

	if (session !== null && accounts.some((a) => a.token === session)) {
		return session;
	}

	const last = readLastActiveToken();
	if (last !== null && accounts.some((a) => a.token === last)) return last;

	return accounts[0]?.token ?? null;
}

// resolveActiveToken picks the token this tab should use and persists it:
// the per-tab token first, then the last active one, then the first stored
// account.
export function resolveActiveToken(
	stored: StoredAccount[] = readAccounts(),
): string | null {
	const session = readSessionToken();
	if (session !== null && stored.some((a) => a.token === session)) {
		return session;
	}
	if (session !== null) removeActiveToken();

	const last = readLastActiveToken();
	if (last !== null && stored.some((a) => a.token === last)) {
		writeActiveToken(last);
		return last;
	}

	const first = stored[0]?.token ?? null;
	if (first !== null) {
		writeActiveToken(first);
		writeLastActiveToken(first);
	}
	return first;
}

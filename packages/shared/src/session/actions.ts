import type { StoredAccount, StoredUser } from "../types/session.ts";
import { mergeAccounts } from "./accounts.ts";
import {
	readAccounts,
	readLastActiveToken,
	removeActiveToken,
	removeLastActiveToken,
	writeAccounts,
	writeActiveToken,
	writeLastActiveToken,
} from "./activeToken.ts";

export type StoredUserPatch = Pick<StoredUser, "id"> &
	Partial<Omit<StoredUser, "id">>;

export function switchAccountStorage(token: string): void {
	writeActiveToken(token);
	writeLastActiveToken(token);
}

export interface AddAccountResult {
	accounts: StoredAccount[];
}

export function addAccountStorage(
	token: string,
	user: StoredUser,
	email: string,
	expiresAt: string,
	sessionId?: string,
	deviceId?: string,
	deviceName?: string,
): AddAccountResult {
	// Re-read storage at write time and merge by user id so an account added
	// concurrently from another tab is not overwritten.
	const accounts = mergeAccounts(readAccounts(), [
		{ token, user, email, expiresAt, sessionId, deviceId, deviceName },
	]);
	writeAccounts(accounts);
	writeActiveToken(token);
	writeLastActiveToken(token);
	return { accounts };
}

export interface RemoveAccountResult {
	accounts: StoredAccount[];
	nextActiveToken: string | null;
	activeWasRemoved: boolean;
}

export function removeAccountStorage(
	token: string,
	activeToken: string | null,
): RemoveAccountResult {
	const accounts = readAccounts().filter((a) => a.token !== token);
	writeAccounts(accounts);
	if (readLastActiveToken() === token) {
		removeLastActiveToken();
	}
	let nextActiveToken = activeToken;
	let activeWasRemoved = false;
	if (activeToken === token) {
		activeWasRemoved = true;
		nextActiveToken = accounts[0]?.token ?? null;
		if (nextActiveToken === null) {
			removeActiveToken();
			removeLastActiveToken();
		} else {
			writeActiveToken(nextActiveToken);
		}
	}
	return { accounts, nextActiveToken, activeWasRemoved };
}

export function updateAccountUserStorage(
	patch: StoredUserPatch,
): StoredAccount[] {
	const accounts = readAccounts().map((a) =>
		a.user.id === patch.id ? { ...a, user: { ...a.user, ...patch } } : a,
	);
	writeAccounts(accounts);
	return accounts;
}

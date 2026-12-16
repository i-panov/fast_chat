import { refreshToken } from "../api/index.ts";
import { getLocks } from "../runtime.ts";
import type { StoredAccount } from "../types/session.ts";
import {
	readAccounts,
	readLastActiveToken,
	readSessionToken,
	writeAccounts,
	writeActiveToken,
	writeLastActiveToken,
} from "./activeToken.ts";

export interface AccountTokenUpdate {
	accounts: StoredAccount[];
	updated: boolean;
	account?: StoredAccount;
	activeSwitched: boolean;
}

export function updateAccountTokenInStorage(
	oldToken: string,
	newToken: string,
	newExpiresAt: string,
): AccountTokenUpdate {
	const stored = readAccounts();
	const account = stored.find((a) => a.token === oldToken);
	const accounts = stored.map((a) =>
		a.token === oldToken
			? { ...a, token: newToken, expiresAt: newExpiresAt }
			: a,
	);
	writeAccounts(accounts);
	const sessionToken = readSessionToken();
	const activeSwitched = sessionToken === oldToken;
	if (activeSwitched) {
		writeActiveToken(newToken);
		if (readLastActiveToken() === oldToken) {
			writeLastActiveToken(newToken);
		}
	}
	return {
		accounts,
		updated: account !== undefined,
		account,
		activeSwitched,
	};
}

export function withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
	if (getLocks().hasNativeLocks()) {
		return getLocks().withLock("fastchat-token-refresh", fn);
	}
	return fn();
}

export function refreshAccountTokenStorage(
	userId: string,
	oldToken: string,
	onUpdated?: (
		update: AccountTokenUpdate,
		newToken: string,
		newExpiresAt: string,
	) => void,
): Promise<{ token: string; expiresAt: string }> {
	const run = async () => {
		const stored = readAccounts();
		const account = stored.find((a) => a.user.id === userId);
		if (account === undefined) {
			throw new Error("account is no longer stored");
		}
		if (account.token !== oldToken) {
			return { token: account.token, expiresAt: account.expiresAt };
		}

		const result = await refreshToken(oldToken);
		const update = updateAccountTokenInStorage(
			oldToken,
			result.token,
			result.expiresAt,
		);
		onUpdated?.(update, result.token, result.expiresAt);
		return { token: result.token, expiresAt: result.expiresAt };
	};
	return withRefreshLock(run);
}

export interface TokenRotationMessage {
	type: "token-rotated";
	userId: string;
	oldToken: string;
	token: string;
	expiresAt: string;
}

// Applies a cross-tab token rotation to shared storage; returns the updates
// the caller should apply to its React state and replacement map.
export function applyTokenRotationToStorage(message: TokenRotationMessage): {
	accounts?: StoredAccount[];
	sessionToken?: string;
	lastActiveToken?: string;
} {
	const stored = readAccounts();
	let changed = false;
	const accounts = stored.map((a) => {
		if (a.user.id !== message.userId || a.token !== message.oldToken) return a;
		changed = true;
		return { ...a, token: message.token, expiresAt: message.expiresAt };
	});
	if (changed) writeAccounts(accounts);
	const sessionToken = readSessionToken();
	let lastActiveToken: string | undefined;
	if (sessionToken === message.oldToken) {
		writeActiveToken(message.token);
		if (readLastActiveToken() === message.oldToken) {
			writeLastActiveToken(message.token);
			lastActiveToken = message.token;
		}
	}
	return {
		accounts: changed ? accounts : undefined,
		sessionToken: sessionToken === message.oldToken ? message.token : undefined,
		lastActiveToken,
	};
}

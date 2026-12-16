import type { StoredAccount, StoredUser } from "../types/session.ts";
import {
	addAccountStorage,
	removeAccountStorage,
	type StoredUserPatch,
	switchAccountStorage,
	updateAccountUserStorage,
} from "./actions.ts";
import {
	readAccounts,
	readLastActiveToken,
	readSessionToken,
	removeActiveToken,
	removeLastActiveToken,
	resolveActiveToken,
} from "./activeToken.ts";
import { applyTokenRotationToStorage } from "./mutations.ts";

// Callbacks let the web/mobile host perform its platform effects without
// duplicating account/session state transitions.
export interface SessionEffects {
	setAccounts(accounts: StoredAccount[]): void;
	setActiveToken(token: string | null): void;
	lockLocalKeys(userId: string): void;
	clearAccountSwitchState(): void;
	clearLocalKeysForAccount(userId: string): Promise<void>;
	deleteAccountDB(userId: string): void;
	navigateToLogin(): void;
}

export function switchAccountSession(
	token: string,
	activeToken: string | null,
	accounts: StoredAccount[],
	effects: SessionEffects,
): void {
	const leaving = accounts.find((a) => a.token === activeToken);
	if (leaving !== undefined) effects.lockLocalKeys(leaving.user.id);
	effects.clearAccountSwitchState();
	switchAccountStorage(token);
	effects.setActiveToken(token);
}

export function addAccountSession(
	params: {
		token: string;
		user: StoredUser;
		email: string;
		expiresAt: string;
		sessionId?: string;
		deviceId?: string;
		deviceName?: string;
	},
	activeAccount: StoredAccount | null,
	effects: SessionEffects,
): void {
	const { accounts } = addAccountStorage(
		params.token,
		params.user,
		params.email,
		params.expiresAt,
		params.sessionId,
		params.deviceId,
		params.deviceName,
	);
	effects.setAccounts(accounts);
	if (activeAccount !== null && activeAccount.user.id !== params.user.id) {
		effects.lockLocalKeys(activeAccount.user.id);
		effects.clearAccountSwitchState();
	}
	effects.setActiveToken(params.token);
}

export function removeAccountSession(
	token: string,
	activeToken: string | null,
	effects: SessionEffects,
): void {
	const result = removeAccountStorage(token, activeToken);
	effects.setAccounts(result.accounts);
	if (result.activeWasRemoved) {
		effects.setActiveToken(result.nextActiveToken);
		if (result.nextActiveToken === null) effects.navigateToLogin();
	}
}

export function updateAccountUserSession(
	patch: StoredUserPatch,
	effects: SessionEffects,
): void {
	effects.setAccounts(updateAccountUserStorage(patch));
}

function dropLeavingAccount(
	leaving: StoredAccount | null,
	effects: SessionEffects,
): void {
	effects.clearAccountSwitchState();
	if (leaving !== null) {
		void effects.clearLocalKeysForAccount(leaving.user.id).finally(() => {
			effects.deleteAccountDB(leaving.user.id);
		});
	}
}

export function logoutSession(
	activeToken: string | null,
	accounts: StoredAccount[],
	effects: SessionEffects,
	revoke: (token: string) => void,
): void {
	const leaving = accounts.find((a) => a.token === activeToken) ?? null;
	removeAccountSession(activeToken ?? "", activeToken, effects);
	dropLeavingAccount(leaving, effects);
	if (activeToken !== null) revoke(activeToken);
}

export async function logoutAllSession(
	activeToken: string | null,
	accounts: StoredAccount[],
	effects: SessionEffects,
	logoutAllOnServer: (token: string) => Promise<void>,
): Promise<void> {
	const leaving = accounts.find((a) => a.token === activeToken) ?? null;
	removeAccountSession(activeToken ?? "", activeToken, effects);
	dropLeavingAccount(leaving, effects);
	if (activeToken !== null) await logoutAllOnServer(activeToken);
}

export function sessionExpiredSession(
	activeToken: string | null,
	accounts: StoredAccount[],
	effects: SessionEffects,
): void {
	if (activeToken === null) return;
	const leaving = accounts.find((a) => a.token === activeToken);
	if (leaving !== undefined) effects.lockLocalKeys(leaving.user.id);
	removeAccountSession(activeToken, activeToken, effects);
	effects.clearAccountSwitchState();
}

export interface UnauthorizedEffects extends SessionEffects {
	replacementFor(token: string): string | undefined;
}

// Handles a 401 for token: drops a stored account or only clears stale
// pointers when the token is unknown/rotated. The caller invokes it while
// holding the cross-tab refresh lock.
export function handleUnauthorizedSession(
	token: string,
	activeToken: string | null,
	effects: UnauthorizedEffects,
): void {
	const stored = readAccounts();
	const account = stored.find((a) => a.token === token);
	if (account === undefined) {
		if (effects.replacementFor(token) !== undefined) return;
		if (readLastActiveToken() === token) removeLastActiveToken();
		if (readSessionToken() === token) {
			const next = resolveActiveToken(stored);
			effects.setActiveToken(next);
			if (next === null) {
				removeActiveToken();
				effects.navigateToLogin();
			}
		}
		return;
	}

	const updated = stored.filter((a) => a.token !== token);
	removeAccountSession(token, activeToken, effects);
	if (readLastActiveToken() === token) removeLastActiveToken();
	effects.lockLocalKeys(account.user.id);
	effects.clearAccountSwitchState();
	if (activeToken === token && updated[0]?.token !== undefined) {
		effects.setActiveToken(updated[0].token);
	}
}

export interface TokenRotationState {
	accounts?: StoredAccount[];
	activeToken?: string;
}

export function applyTokenRotationSession(message: {
	userId: string;
	oldToken: string;
	token: string;
	expiresAt: string;
}): TokenRotationState {
	const update = applyTokenRotationToStorage({
		type: "token-rotated",
		...message,
	});
	return {
		accounts: update.accounts,
		activeToken: update.sessionToken,
	};
}

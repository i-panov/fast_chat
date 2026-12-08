import {
	type Dispatch,
	type SetStateAction,
	useCallback,
	useEffect,
} from "react";
import { refreshToken } from "../../api.ts";
import { clearAccountSwitchState } from "../../clearAllData.ts";
import { lockLocalKeys } from "../../e2ee/keys.ts";
import { getRouter } from "../../router.tsx";
import {
	readAccounts,
	readLastActiveToken,
	readSessionToken,
	removeActiveToken,
	removeLastActiveToken,
	resolveActiveToken,
	type StoredAccount,
	writeAccounts,
	writeActiveToken,
	writeLastActiveToken,
} from "../../utils/activeToken.ts";
import {
	broadcastTokenRotation,
	onTokenRotation,
} from "../../utils/authChannel.ts";
import {
	onUnauthorized,
	registerTokenReplacement,
	replacementToken,
} from "../../utils/authEvents.ts";

// Web Locks serializes refreshes across tabs of the same origin. Without the
// API (older webviews, tests) the caller still refreshes, just without the
// cross-tab mutex.
function withRefreshLock<T>(fn: () => T | Promise<T>): Promise<T> {
	const locks = (
		navigator as Navigator & { locks?: { request: LockManager["request"] } }
	).locks;
	if (locks === undefined) return Promise.resolve(fn());
	return locks.request("fastchat-token-refresh", fn);
}

export function useTokenRotationSync(
	setAccounts: (accounts: StoredAccount[]) => void,
	setActiveToken: (token: string) => void,
) {
	useEffect(() => {
		return onTokenRotation((message) => {
			const stored = readAccounts();
			let changed = false;
			const updated = stored.map((a) => {
				if (a.user.id !== message.userId || a.token !== message.oldToken) {
					return a;
				}
				changed = true;
				return { ...a, token: message.token, expiresAt: message.expiresAt };
			});
			if (changed) {
				writeAccounts(updated);
				setAccounts(updated);
			}
			registerTokenReplacement(message.oldToken, message.token);
			if (readSessionToken() === message.oldToken) {
				setActiveToken(message.token);
				writeActiveToken(message.token);
				if (readLastActiveToken() === message.oldToken) {
					writeLastActiveToken(message.token);
				}
			}
		});
	}, [setAccounts, setActiveToken]);
}

// Split boundary is the trigger, not the state: this lives in refresh.ts
// because a 401 fires it, even though it mutates session state. A new
// session mutation on a different trigger belongs in session.ts, not here.
export function useUnauthorizedSync(
	activeToken: string | null,
	setAccounts: (accounts: StoredAccount[]) => void,
	setActiveToken: (token: string | null) => void,
) {
	useEffect(() => {
		function handleUnauthorized(token: string) {
			const stored = readAccounts();
			const account = stored.find((a) => a.token === token);
			if (account === undefined) {
				// A 401 races a token rotation: the server replaces the token
				// hash on refresh while a request with the old token is still
				// in flight. If another tab already stored the new token, the
				// old one is simply gone from the list — deleting anything
				// here would log the user out by accident.
				if (replacementToken(token) !== undefined) return;
				// Not stored at all: only scrub the pointers that still
				// reference the dead session.
				if (readLastActiveToken() === token) removeLastActiveToken();
				if (readSessionToken() === token) {
					const next = resolveActiveToken(stored);
					setActiveToken(next);
					if (next === null) {
						removeActiveToken();
						void getRouter().navigate({
							to: "/login",
							search: { add: undefined },
						});
					}
				}
				return;
			}

			const updated = stored.filter((a) => a.token !== token);
			writeAccounts(updated);
			setAccounts(updated);
			if (readLastActiveToken() === token) {
				removeLastActiveToken();
			}
			// An expired or rejected session is not a decision to erase local
			// data: keeping the account database (and its E2EE key) lets the
			// same account resume after a fresh login. explicit logout and
			// "clear data" still delete it. The unlocked master key, however,
			// must not stay in memory for a session that is dead.
			lockLocalKeys(account.user.id);
			clearAccountSwitchState();
			if (activeToken === token) {
				const next = updated[0]?.token ?? null;
				setActiveToken(next);
				if (next === null) {
					removeActiveToken();
					void getRouter().navigate({
						to: "/login",
						search: { add: undefined },
					});
				} else {
					writeActiveToken(next);
				}
			}
		}

		return onUnauthorized((token) => {
			// Take the refresh lock first: refreshAccountToken may be holding
			// it while the server has already rotated the token, and the check
			// above must run against the post-rotation storage.
			void withRefreshLock(() => handleUnauthorized(token));
		});
	}, [activeToken, setAccounts, setActiveToken]);
}

export function useTokenActions(
	setAccounts: Dispatch<SetStateAction<StoredAccount[]>>,
	setActiveToken: Dispatch<SetStateAction<string | null>>,
) {
	const updateAccountToken = useCallback(
		(oldToken: string, newToken: string, newExpiresAt: string) => {
			const stored = readAccounts();
			const account = stored.find((a) => a.token === oldToken);
			const updated = stored.map((a) =>
				a.token === oldToken
					? { ...a, token: newToken, expiresAt: newExpiresAt }
					: a,
			);
			writeAccounts(updated);
			setAccounts(updated);
			if (readSessionToken() === oldToken) {
				setActiveToken(newToken);
				writeActiveToken(newToken);
				if (readLastActiveToken() === oldToken) {
					writeLastActiveToken(newToken);
				}
			}
			if (account !== undefined) {
				registerTokenReplacement(oldToken, newToken);
				broadcastTokenRotation({
					type: "token-rotated",
					userId: account.user.id,
					oldToken,
					token: newToken,
					expiresAt: newExpiresAt,
				});
			}
		},
		[setAccounts, setActiveToken],
	);

	const refreshAccountToken = useCallback(
		(userId: string, oldToken: string) => {
			return withRefreshLock(async () => {
				// Another tab may have rotated the token while this tab was
				// waiting for the lock. Re-read storage instead of refreshing
				// the same session twice.
				const stored = readAccounts();
				const account = stored.find((a) => a.user.id === userId);
				if (account === undefined) {
					throw new Error("account is no longer stored");
				}
				if (account.token !== oldToken) {
					return { token: account.token, expiresAt: account.expiresAt };
				}

				const result = await refreshToken(oldToken);
				updateAccountToken(oldToken, result.token, result.expiresAt);
				return { token: result.token, expiresAt: result.expiresAt };
			});
		},
		[updateAccountToken],
	);

	return { updateAccountToken, refreshAccountToken };
}

import {
	applyTokenRotationToStorage,
	refreshAccountTokenStorage,
	updateAccountTokenInStorage,
	withRefreshLock,
} from "@fastchat/shared/session/mutations";
import {
	type Dispatch,
	type SetStateAction,
	useCallback,
	useEffect,
} from "react";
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

export function useTokenRotationSync(
	setAccounts: (accounts: StoredAccount[]) => void,
	setActiveToken: (token: string) => void,
) {
	useEffect(() => {
		return onTokenRotation((message) => {
			const update = applyTokenRotationToStorage(message);
			if (update.accounts !== undefined) setAccounts(update.accounts);
			registerTokenReplacement(message.oldToken, message.token);
			if (update.sessionToken !== undefined) {
				setActiveToken(update.sessionToken);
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
				if (replacementToken(token) !== undefined) return;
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
			void withRefreshLock(() => {
				handleUnauthorized(token);
				return Promise.resolve();
			});
		});
	}, [activeToken, setAccounts, setActiveToken]);
}

export function useTokenActions(
	setAccounts: Dispatch<SetStateAction<StoredAccount[]>>,
	setActiveToken: Dispatch<SetStateAction<string | null>>,
) {
	const updateAccountToken = useCallback(
		(oldToken: string, newToken: string, newExpiresAt: string) => {
			const update = updateAccountTokenInStorage(
				oldToken,
				newToken,
				newExpiresAt,
			);
			setAccounts(update.accounts);
			if (update.activeSwitched) setActiveToken(newToken);
			if (update.account !== undefined) {
				registerTokenReplacement(oldToken, newToken);
				broadcastTokenRotation({
					type: "token-rotated",
					userId: update.account.user.id,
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
			return refreshAccountTokenStorage(
				userId,
				oldToken,
				(update, newToken, newExpiresAt) => {
					setAccounts(update.accounts);
					if (update.activeSwitched) setActiveToken(newToken);
					if (update.account !== undefined) {
						registerTokenReplacement(oldToken, newToken);
						broadcastTokenRotation({
							type: "token-rotated",
							userId: update.account.user.id,
							oldToken,
							token: newToken,
							expiresAt: newExpiresAt,
						});
					}
				},
			);
		},
		[setAccounts, setActiveToken],
	);

	return { updateAccountToken, refreshAccountToken };
}

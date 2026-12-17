import {
	applyTokenRotationSession,
	handleUnauthorizedSession,
} from "@fastchat/shared/session/controller";
import {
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
import type { StoredAccount } from "../../utils/activeToken.ts";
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
			const update = applyTokenRotationSession(message);
			if (update.accounts !== undefined) setAccounts(update.accounts);
			registerTokenReplacement(message.oldToken, message.token);
			if (update.activeToken !== undefined) setActiveToken(update.activeToken);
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
		return onUnauthorized((token) => {
			void withRefreshLock(() => {
				handleUnauthorizedSession(token, activeToken, {
					setAccounts,
					setActiveToken,
					lockLocalKeys: (userId) => lockLocalKeys(userId),
					clearAccountSwitchState: () => clearAccountSwitchState(),
					clearLocalKeysForAccount: () => Promise.resolve(),
					deleteAccountDB: () => {},
					navigateToLogin: () =>
						void getRouter().navigate({
							to: "/login",
							search: { add: undefined },
						}),
					replacementFor: (t) => replacementToken(t),
				});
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

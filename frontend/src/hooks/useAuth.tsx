import { createContext, type ReactNode, useContext } from "react";
import {
	useTokenActions,
	useTokenRotationSync,
	useUnauthorizedSync,
} from "./auth/refresh.ts";
import {
	type AuthContextValue,
	useProfileRefresh,
	useSessionAccounts,
	useSessionActions,
	useSessionHydration,
} from "./auth/session.ts";
import { useSessionRefresh } from "./useSessionRefresh.ts";

// Security note: account tokens are kept in localStorage in plaintext, so
// any XSS in this origin can steal every stored session. This is accepted
// as a trade-off for multi-account persistence without a backend session
// broker. Mitigations in place: short-lived tokens with refresh
// (updateAccountToken), dropping the token on first 401 (onUnauthorized),
// and scrubbing every reference on remove/logout. Do not add more secrets
// to these keys, and keep the XSS surface (dangerouslySetInnerHTML,
// untrusted URLs) minimal.

const AuthContext = createContext<AuthContextValue | null>(null);

function useAuthState(): AuthContextValue {
	const { accounts, activeAccount, activeToken, setAccounts, setActiveToken } =
		useSessionAccounts();
	const {
		switchAccountWithCleanup,
		addAccount,
		removeAccount,
		updateAccountUser,
		logout,
		logoutAll,
		sessionExpired,
	} = useSessionActions(
		accounts,
		activeToken,
		activeAccount,
		setAccounts,
		setActiveToken,
	);
	const { updateAccountToken, refreshAccountToken } = useTokenActions(
		setAccounts,
		setActiveToken,
	);

	useUnauthorizedSync(activeToken, setAccounts, setActiveToken);
	useTokenRotationSync(setAccounts, setActiveToken);
	useSessionHydration(activeAccount, setAccounts);
	useSessionRefresh(activeAccount, refreshAccountToken);
	const profileRefreshing = useProfileRefresh(activeAccount, updateAccountUser);

	return {
		accounts,
		activeAccount,
		profileRefreshing,
		switchAccount: switchAccountWithCleanup,
		addAccount,
		removeAccount,
		updateAccountToken,
		updateAccountUser,
		logout,
		logoutAll,
		sessionExpired,
		refreshAccountToken,
	};
}

export function AuthProvider({ children }: { children: ReactNode }) {
	const value = useAuthState();
	return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
	const ctx = useContext(AuthContext);
	if (ctx === null) {
		throw new Error("useAuth must be used within AuthProvider");
	}
	return ctx;
}

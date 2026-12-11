import {
	type Dispatch,
	type SetStateAction,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import {
	getMyProfile,
	getSessions,
	logoutAllSessions,
	revokeSession,
} from "../../api.ts";
import {
	clearAccountSwitchState,
	deleteAccountDB,
} from "../../clearAllData.ts";
import {
	clearBackgroundSession,
	setBackgroundSession,
} from "../../db/backgroundSession.ts";
import {
	setActiveAccountKey,
	setActiveAccountKeySilently,
} from "../../db/init.ts";
import { notify } from "../../db/notify.ts";
import { ensureOptimisticOrphanSweep } from "../../db/optimisticWrites.ts";
import { clearLocalKeys, lockLocalKeys } from "../../e2ee/keys.ts";
import { getRouter } from "../../router.tsx";
import {
	ACCOUNTS_KEY,
	readAccounts,
	readLastActiveToken,
	removeActiveToken,
	removeLastActiveToken,
	resolveActiveToken,
	type StoredAccount,
	type StoredUser,
	writeAccounts,
	writeActiveToken,
	writeLastActiveToken,
} from "../../utils/activeToken.ts";
import { getDeviceId, getDeviceName } from "../../utils/device.ts";

export type StoredUserPatch = Pick<StoredUser, "id"> &
	Partial<Omit<StoredUser, "id">>;

export interface AuthContextValue {
	accounts: StoredAccount[];
	activeAccount: StoredAccount | null;
	// True while the cached role is being refreshed from GET /me. The admin
	// screen waits for it instead of flashing "access denied" after a grant.
	profileRefreshing: boolean;
	switchAccount: (token: string) => void;
	addAccount: (
		token: string,
		user: StoredUser,
		email: string,
		expiresAt: string,
		sessionId?: string,
		deviceId?: string,
		deviceName?: string,
	) => void;
	removeAccount: (token: string) => void;
	updateAccountToken: (
		oldToken: string,
		newToken: string,
		newExpiresAt: string,
	) => void;
	updateAccountUser: (user: StoredUserPatch) => void;
	logout: () => void;
	logoutAll: () => Promise<void>;
	// sessionExpired drops the dead token without erasing the account's local
	// database or E2EE key; the user can log back in and resume.
	sessionExpired: () => void;
	refreshAccountToken: (
		userId: string,
		oldToken: string,
	) => Promise<{ token: string; expiresAt: string }>;
}

function mergeAccounts(
	current: StoredAccount[],
	incoming: StoredAccount[],
): StoredAccount[] {
	// Union by user id for concurrent multi-tab writes: the token is a
	// rotating field, not an identity — merging by token would resurrect a
	// stale entry as a ghost duplicate after updateAccountToken rotates
	// t1->t2 in another tab (incoming=[t2], prev=[t1]). Incoming wins on
	// field conflicts (fresher refresh).
	const byUser = new Map(current.map((a) => [a.user.id, a] as const));
	for (const a of incoming) byUser.set(a.user.id, a);
	return [...byUser.values()];
}

// Accounts stored before multi-device do not carry a session id. Resolve the
// current one lazily: the devices list and the E2EE guard need it.
export function useSessionHydration(
	activeAccount: StoredAccount | null,
	setAccounts: (accounts: StoredAccount[]) => void,
) {
	useEffect(() => {
		// Hydrate when the stored account has no session id yet, including the
		// empty-string value older builds could write.
		if (
			activeAccount === null ||
			(activeAccount.sessionId !== undefined && activeAccount.sessionId !== "")
		) {
			return;
		}

		const token = activeAccount.token;
		const userID = activeAccount.user.id;
		let cancelled = false;
		try {
			void getSessions(token)
				.then((result) => {
					if (cancelled) return;
					const stored = readAccounts();
					const updated = stored.map((a) =>
						a.user.id === userID
							? {
									...a,
									sessionId: result.currentSessionId,
									deviceId: a.deviceId ?? getDeviceId(),
									deviceName: a.deviceName ?? getDeviceName(),
								}
							: a,
					);
					writeAccounts(updated);
					setAccounts(updated);
				})
				.catch(() => {
					// The next refresh retries; the devices list remains usable
					// without a stored session id.
				});
		} catch {
			// Partial API mocks in unit tests may omit this function; real
			// builds always provide it.
		}

		return () => {
			cancelled = true;
		};
	}, [activeAccount, setAccounts]);
}

// The stored account carries the role from login time. Refresh only the
// authorization-relevant fields on load so a grant or revoke in the admin panel
// reaches the UI without a logout/login round trip. Nick and avatar are left to
// the profile flow and SSE: writing the snapshot returned here could revert a
// concurrent rename from another tab.
const PROFILE_REFRESH_TIMEOUT_MS = 8_000;

export function useProfileRefresh(
	activeAccount: StoredAccount | null,
	updateAccountUser: (user: StoredUserPatch) => void,
): boolean {
	const token = activeAccount?.token ?? null;
	const userId = activeAccount?.user.id ?? null;
	// Start in the refreshing state when an account is already active: the
	// effect runs after the first paint, and a false initial value would let
	// /admin flash the forbidden alert for one frame.
	const [refreshing, setRefreshing] = useState(activeAccount !== null);

	useEffect(() => {
		if (token === null || userId === null) {
			setRefreshing(false);
			return;
		}

		let cancelled = false;
		const controller = new AbortController();
		const timer = setTimeout(
			() => controller.abort(),
			PROFILE_REFRESH_TIMEOUT_MS,
		);
		setRefreshing(true);
		const done = () => {
			clearTimeout(timer);
			if (!cancelled) setRefreshing(false);
		};

		try {
			void getMyProfile(token, controller.signal)
				.then(({ user }) => {
					if (cancelled) return;
					// Key by the local account, not the response id: an id
					// mismatch must not silently leave the role stale.
					updateAccountUser({
						id: userId,
						isAdmin: user.isAdmin === true,
						isBot: user.isBot === true,
					});
				})
				.catch(() => {
					// Keep the cached role when the network is down or the
					// request timed out. A 401 is already handled by request()'s
					// unauthorized policy.
				})
				.finally(done);
		} catch {
			// Partial API mocks in unit tests may omit the export; the real
			// build always provides it.
			done();
		}

		return () => {
			cancelled = true;
			clearTimeout(timer);
			controller.abort();
		};
	}, [token, userId, updateAccountUser]);

	return refreshing;
}

export function useSessionAccounts() {
	const [accounts, setAccounts] = useState<StoredAccount[]>(readAccounts);
	const [activeToken, setActiveToken] = useState<string | null>(() =>
		resolveActiveToken(accounts),
	);
	// Restore the active token when the account list changes and no token
	// is currently active (e.g. accounts arrived from another tab).
	const [prevAccounts, setPrevAccounts] = useState(accounts);
	if (accounts !== prevAccounts) {
		setPrevAccounts(accounts);
		if (activeToken === null) {
			const resolved = resolveActiveToken(accounts);
			if (resolved !== null) setActiveToken(resolved);
		}
	}

	useEffect(() => {
		function handleStorage(e: StorageEvent) {
			// e.key === null is a full localStorage.clear() from another tab.
			if (e.key !== ACCOUNTS_KEY && e.key !== null) return;
			const incoming = readAccounts();
			setAccounts((prev) => {
				// A pure removal (incoming ⊆ prev) replaces the state so
				// a logged-out session is not resurrected; otherwise
				// union by user id so a concurrent add is not lost.
				// Identity is the user id (see mergeAccounts): token
				// rotation must not look like a new account.
				const isPureRemoval = incoming.every((a) =>
					prev.some((p) => p.user.id === a.user.id),
				);
				if (isPureRemoval) return incoming;
				return mergeAccounts(prev, incoming);
			});
		}
		window.addEventListener("storage", handleStorage);
		return () => window.removeEventListener("storage", handleStorage);
	}, []);

	const activeAccount =
		activeToken === null
			? null
			: (accounts.find((a) => a.token === activeToken) ?? null);
	const activeUserIdRef = useRef<string | null>(null);
	useEffect(() => {
		if (activeAccount !== null) activeUserIdRef.current = activeAccount.user.id;
	}, [activeAccount]);

	// A logout or 401 in another tab only rewrites the shared account list;
	// this tab keeps its own sessionStorage token. Reconcile the two so the
	// tab either falls through to the next stored account or leaves for the
	// login page instead of rendering an empty chat that /login redirects
	// back into.
	useEffect(() => {
		if (activeToken === null) return;
		if (accounts.some((a) => a.token === activeToken)) return;

		const leaving = activeUserIdRef.current;
		if (leaving !== null) lockLocalKeys(leaving);

		const next = resolveActiveToken(accounts);
		if (next !== null) {
			setActiveToken(next);
			return;
		}
		removeActiveToken();
		removeLastActiveToken();
		setActiveToken(null);
		void getRouter().navigate({ to: "/login", search: { add: undefined } });
	}, [accounts, activeToken]);

	// Select the account database synchronously: the children's effects run
	// before this provider's effects, and a key lookup in that window must
	// not read the shared pre-account database (the key would be generated
	// there and the "new key" prompt would return after every reload).
	setActiveAccountKeySilently(activeAccount?.user.id ?? null);

	useEffect(() => {
		const accountKey = activeAccount?.user.id ?? null;
		setActiveAccountKey(accountKey);
		// The render-time selection above is silent by design; the live
		// queries still have to re-read from the new database.
		notify();

		// The Service Worker cannot read the session storage: mirror the
		// active credentials so Background Sync can flush the outbox after
		// the last window is closed. Logout removes them.
		if (activeAccount === null) {
			void clearBackgroundSession();
			return;
		}

		void setBackgroundSession({
			token: activeAccount.token,
			accountKey: activeAccount.user.id,
		});

		// One-time cleanup of staged blobs stranded by pre-atomic crashes
		// (row written, enqueue never landed). Silent and best-effort: a
		// failure must not block sign-in, and the flag makes it run once.
		void ensureOptimisticOrphanSweep().catch((err: unknown) => {
			console.warn("orphan blob sweep failed:", err);
		});
	}, [activeAccount]);

	return {
		accounts,
		activeAccount,
		activeToken,
		setAccounts,
		setActiveToken,
	};
}

export function useSessionActions(
	accounts: StoredAccount[],
	activeToken: string | null,
	activeAccount: StoredAccount | null,
	setAccounts: Dispatch<SetStateAction<StoredAccount[]>>,
	setActiveToken: Dispatch<SetStateAction<string | null>>,
) {
	const switchAccount = useCallback(
		(token: string) => {
			setActiveToken(token);
			writeActiveToken(token);
			writeLastActiveToken(token);
		},
		[setActiveToken],
	);

	const addAccount = useCallback(
		(
			token: string,
			user: StoredUser,
			email: string,
			expiresAt: string,
			sessionId?: string,
			deviceId?: string,
			deviceName?: string,
		) => {
			// Re-read storage at write time and merge by user id so an account
			// added concurrently from another tab is not overwritten.
			const updated = mergeAccounts(readAccounts(), [
				{ token, user, email, expiresAt, sessionId, deviceId, deviceName },
			]);
			writeAccounts(updated);
			setAccounts(updated);
			// Signing in as another account must not leave the previous
			// account's master key unlocked in memory.
			if (activeAccount !== null && activeAccount.user.id !== user.id) {
				lockLocalKeys(activeAccount.user.id);
				clearAccountSwitchState();
			}
			setActiveToken(token);
			writeActiveToken(token);
			writeLastActiveToken(token);
		},
		[activeAccount, setAccounts, setActiveToken],
	);

	const removeAccount = useCallback(
		(token: string) => {
			const updated = readAccounts().filter((a) => a.token !== token);
			writeAccounts(updated);
			setAccounts(updated);
			// Scrub the last-active pointer when it referenced the removed
			// session, or a restart would keep pointing at a dead token.
			if (readLastActiveToken() === token) {
				removeLastActiveToken();
			}
			if (activeToken === token) {
				const next = updated[0]?.token ?? null;
				setActiveToken(next);
				if (next === null) {
					removeActiveToken();
					removeLastActiveToken();
					void getRouter().navigate({
						to: "/login",
						search: { add: undefined },
					});
				} else {
					writeActiveToken(next);
				}
			}
		},
		[activeToken, setAccounts, setActiveToken],
	);

	const updateAccountUser = useCallback(
		(user: StoredUserPatch) => {
			const updated = readAccounts().map((a) =>
				// Merge: profile updates carry only the fields they changed, and
				// replacing the whole object would drop isAdmin/isBot.
				a.user.id === user.id ? { ...a, user: { ...a.user, ...user } } : a,
			);
			writeAccounts(updated);
			setAccounts(updated);
		},
		[setAccounts],
	);

	const switchAccountWithCleanup = useCallback(
		(token: string) => {
			// Do not leave the previous account's master key unlocked in
			// memory while another account is active.
			const leaving = accounts.find((a) => a.token === activeToken);
			if (leaving !== undefined) lockLocalKeys(leaving.user.id);
			clearAccountSwitchState();
			switchAccount(token);
		},
		[accounts, activeToken, switchAccount],
	);

	const logout = useCallback(() => {
		const token = activeToken;
		const leaving = accounts.find((a) => a.token === token) ?? null;
		removeAccount(token ?? "");
		clearAccountSwitchState();
		if (leaving !== null) {
			void clearLocalKeys().finally(() => deleteAccountDB(leaving.user.id));
		}

		// The token is revoked on the server as well: a token that only
		// disappears from this browser stays usable until it expires.
		if (token !== null) {
			void revokeSession(token);
		}
	}, [activeToken, accounts, removeAccount]);

	// logoutAll resolves only after the server has revoked the other devices:
	// the local session is dropped first, and a failed request is reported to
	// the caller so the UI does not claim that every device was signed out.
	const logoutAll = useCallback(async () => {
		const token = activeToken;
		const leaving = accounts.find((a) => a.token === token) ?? null;
		removeAccount(token ?? "");
		clearAccountSwitchState();
		if (leaving !== null) {
			void clearLocalKeys().finally(() => deleteAccountDB(leaving.user.id));
		}
		if (token !== null) {
			await logoutAllSessions(token);
		}
	}, [activeToken, accounts, removeAccount]);

	const sessionExpired = useCallback(() => {
		const token = activeToken;
		if (token === null) return;
		const leaving = accounts.find((a) => a.token === token);
		if (leaving !== undefined) lockLocalKeys(leaving.user.id);
		removeAccount(token);
		clearAccountSwitchState();
	}, [activeToken, accounts, removeAccount]);

	return {
		switchAccount,
		switchAccountWithCleanup,
		addAccount,
		removeAccount,
		updateAccountUser,
		logout,
		logoutAll,
		sessionExpired,
	};
}

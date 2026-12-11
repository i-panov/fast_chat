import { useEffect } from "react";
import type { StoredAccount } from "../utils/activeToken.ts";

// A session is refreshed a few days before it expires, on app start and when
// the tab becomes visible again. The SSE stream already refreshes it five
// minutes before expiry, but a closed or frozen tab has no stream: without
// this check a seven-day session would expire unrefreshed and the next API
// call would drop the account on 401.
const SESSION_REFRESH_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

// refreshDue reports whether expiresAt is close enough that opening the app
// should rotate the token. An expired or malformed value is left to the
// server: a 401 is the source of truth, and the client clock may be wrong.
export function refreshDue(
	expiresAt: string,
	now: number = Date.now(),
): boolean {
	const deadline = Date.parse(expiresAt);
	if (Number.isNaN(deadline)) return false;

	const remaining = deadline - now;
	return remaining > 0 && remaining <= SESSION_REFRESH_WINDOW_MS;
}

type RefreshAccountToken = (
	userId: string,
	oldToken: string,
) => Promise<{ token: string; expiresAt: string }>;

export function useSessionRefresh(
	account: StoredAccount | null,
	refreshAccountToken: RefreshAccountToken,
): void {
	useEffect(() => {
		if (account === null) return;

		const refreshIfDue = () => {
			if (!refreshDue(account.expiresAt)) return;
			// A real 401 is already handled by onUnauthorized. A network or
			// 5xx failure leaves the stored token untouched, so the next
			// focus or visibility change can try again.
			void refreshAccountToken(account.user.id, account.token).catch(
				() => undefined,
			);
		};

		refreshIfDue();

		const onVisibilityChange = () => {
			if (document.visibilityState === "visible") refreshIfDue();
		};
		document.addEventListener("visibilitychange", onVisibilityChange);
		window.addEventListener("focus", refreshIfDue);

		return () => {
			document.removeEventListener("visibilitychange", onVisibilityChange);
			window.removeEventListener("focus", refreshIfDue);
		};
	}, [account, refreshAccountToken]);
}

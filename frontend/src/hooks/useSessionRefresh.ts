import { refreshDue } from "@fastchat/shared/session/refresh";
import { useEffect } from "react";
import type { StoredAccount } from "../utils/activeToken.ts";

export { refreshDue } from "@fastchat/shared/session/refresh";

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

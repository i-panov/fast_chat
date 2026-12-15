import { getEvents } from "../runtime.ts";
import { KEY_TAB_ID } from "./tabId.ts";

// Cross-tab channel for an explicit "lock now": auto-lock already runs in each
// tab, but a manual lock must not leave another tab of the same account
// unlocked in memory.
const LOCAL_LOCK_CHANNEL = "fastchat-local-lock";

interface LockRequest {
	scope: string;
	tabId: string;
}

export function postLockRequest(scope: string): void {
	getEvents().broadcast(LOCAL_LOCK_CHANNEL, {
		scope,
		tabId: KEY_TAB_ID,
	} satisfies LockRequest);
}

export function listenForLockRequests(
	onLock: (scope: string) => void,
): () => void {
	return getEvents().onBroadcast(LOCAL_LOCK_CHANNEL, (raw) => {
		const data = raw as Partial<LockRequest> | null;
		if (typeof data?.scope !== "string") return;
		if (data.tabId === KEY_TAB_ID) return;
		onLock(data.scope);
	});
}

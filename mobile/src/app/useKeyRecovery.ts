import {
	clearPendingRecovery,
	getMyKeyPair,
	onRecoveryNeeded,
} from "@fastchat/shared/e2ee/keys";
import { useCallback, useEffect, useState } from "react";

// Mirrors the web RecoveryModal trigger: shared ensureAccountKeys emits
// recovery-needed when this device has no local key but the server holds a
// backup. The mobile client previously ignored that event (only a
// console.warn), leaving the user with chats but no decryptable messages.
export interface KeyRecoveryState {
	recoveryNeeded: boolean;
	markRecoveryHandled: () => void;
	refreshKeyPresence: () => Promise<void>;
}

export function useKeyRecovery(
	activeToken: string | undefined,
): KeyRecoveryState {
	const [recoveryNeeded, setRecoveryNeeded] = useState(false);

	useEffect(() => {
		setRecoveryNeeded(false);
		if (activeToken === undefined || activeToken === "") return;
		let alive = true;
		const off = onRecoveryNeeded((evtToken) => {
			if (evtToken === activeToken && alive) {
				setRecoveryNeeded(true);
			}
		});
		// The event may have fired before this hook mounted (ensureAccountKeys
		// runs from useMobileClient). Re-check presence directly: no local
		// key + authenticated session means recovery is the right prompt
		// only when the server actually has a backup — onRecoveryNeeded
		// remains the authoritative signal, this is just a mount-time probe
		// for the already-thrown case. We probe local presence and, if
		// absent, keep listening; the next ensure/sync attempt re-emits.
		void getMyKeyPair()
			.then((pair) => {
				if (alive && pair === null) {
					// Defer to the event: do not guess backup existence here.
				}
			})
			.catch(() => undefined);
		return () => {
			alive = false;
			off();
		};
	}, [activeToken]);

	const markRecoveryHandled = useCallback(() => {
		clearPendingRecovery(activeToken);
		setRecoveryNeeded(false);
	}, [activeToken]);

	const refreshKeyPresence = useCallback(async () => {
		try {
			const pair = await getMyKeyPair();
			if (pair !== null) setRecoveryNeeded(false);
		} catch {
			// Keep the current prompt state on probe failure.
		}
	}, []);

	return { recoveryNeeded, markRecoveryHandled, refreshKeyPresence };
}

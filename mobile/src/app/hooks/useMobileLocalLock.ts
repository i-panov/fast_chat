import { hasLocalLock, isLocalLockUnlocked } from "@fastchat/shared/e2ee/keys";
import {
	onLocalLockChanged,
	requestLocalLock,
} from "@fastchat/shared/e2ee/localLock";
import {
	DEFAULT_LOCK_SETTINGS,
	getLocalLockSettings,
	type LocalLockSettings,
	onLocalLockSettingsChanged,
} from "@fastchat/shared/e2ee/localLockSettings";
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

export interface MobileLocalLockState {
	enabled: boolean;
	locked: boolean;
}

let lastActivityAt = Date.now();
const activityListeners = new Set<() => void>();

// Called from the root view on every touch/pointer interaction. Keeping the
// timestamp at module level lets the lock hook schedule inactivity without
// threading callbacks through every screen.
export function noteMobileUserActivity(): void {
	lastActivityAt = Date.now();
	for (const listener of activityListeners) listener();
}

export function useMobileLocalLock(
	activeToken: string | null,
): MobileLocalLockState {
	const [state, setState] = useState<MobileLocalLockState>({
		enabled: false,
		locked: false,
	});
	const hiddenAtRef = useRef<number | null>(null);
	const settingsRef = useRef<LocalLockSettings>(DEFAULT_LOCK_SETTINGS);
	const inactivityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const armInactivityRef = useRef<() => void>(() => undefined);
	const stateRef = useRef<MobileLocalLockState>(state);

	useEffect(() => {
		stateRef.current = state;
	}, [state]);

	useEffect(() => {
		if (activeToken === null) {
			setState({ enabled: false, locked: false });
			return;
		}
		let alive = true;
		const refresh = () => {
			void hasLocalLock()
				.then((enabled) => {
					if (!alive) return;
					setState((previous) => {
						const locked = enabled && !isLocalLockUnlocked();
						return previous.enabled === enabled && previous.locked === locked
							? previous
							: { enabled, locked };
					});
					if (!enabled || isLocalLockUnlocked()) {
						lastActivityAt = Date.now();
					}
				})
				.catch(() => undefined);
		};
		const refreshSettings = () => {
			void getLocalLockSettings()
				.then((value) => {
					if (!alive) return;
					settingsRef.current = value;
					armInactivity();
				})
				.catch(() => undefined);
		};
		const clearInactivity = () => {
			if (inactivityTimerRef.current !== null) {
				clearTimeout(inactivityTimerRef.current);
				inactivityTimerRef.current = null;
			}
		};
		const fireInactivity = () => {
			inactivityTimerRef.current = null;
			if (stateRef.current.enabled && !stateRef.current.locked) {
				requestLocalLock(false);
			}
		};
		const armInactivity = () => {
			clearInactivity();
			const inactivityMs = settingsRef.current.inactivityMs;
			if (
				!stateRef.current.enabled ||
				stateRef.current.locked ||
				inactivityMs === null
			) {
				return;
			}
			const elapsed = Date.now() - lastActivityAt;
			const remaining = Math.max(0, inactivityMs - elapsed);
			inactivityTimerRef.current = setTimeout(fireInactivity, remaining);
		};
		armInactivityRef.current = armInactivity;
		const onActivity = () => {
			armInactivity();
		};
		const checkAfterBackground = (now: number): boolean => {
			const hiddenAt = hiddenAtRef.current;
			hiddenAtRef.current = null;
			if (hiddenAt === null || !stateRef.current.enabled) return false;
			if (stateRef.current.locked) return true;
			const elapsed = now - hiddenAt;
			const settings = settingsRef.current;
			if (
				(settings.backgroundMs !== null && elapsed >= settings.backgroundMs) ||
				(settings.inactivityMs !== null &&
					now - lastActivityAt >= settings.inactivityMs)
			) {
				requestLocalLock(false);
				return true;
			}
			return false;
		};

		refresh();
		refreshSettings();
		armInactivity();
		const off = onLocalLockChanged(refresh);
		const offSettings = onLocalLockSettingsChanged(refreshSettings);
		activityListeners.add(onActivity);
		const subscription = AppState.addEventListener("change", (next) => {
			if (next === "background" || next === "inactive") {
				hiddenAtRef.current = Date.now();
				if (
					stateRef.current.enabled &&
					!stateRef.current.locked &&
					settingsRef.current.backgroundMs === 0
				) {
					hiddenAtRef.current = null;
					requestLocalLock(false);
				}
				return;
			}
			if (next !== "active") return;
			const now = Date.now();
			if (!checkAfterBackground(now)) {
				lastActivityAt = now;
				armInactivity();
			}
		});
		return () => {
			alive = false;
			clearInactivity();
			off();
			offSettings();
			activityListeners.delete(onActivity);
			subscription.remove();
		};
	}, [activeToken]);

	useEffect(() => {
		void state.enabled;
		if (state.locked) {
			if (inactivityTimerRef.current !== null) {
				clearTimeout(inactivityTimerRef.current);
				inactivityTimerRef.current = null;
			}
		} else {
			armInactivityRef.current();
		}
	}, [state.enabled, state.locked]);

	return state;
}

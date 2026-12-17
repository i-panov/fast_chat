import { hasLocalLock, isLocalLockUnlocked } from "@fastchat/shared/e2ee/keys";
import {
	onLocalLockChanged,
	requestLocalLock,
} from "@fastchat/shared/e2ee/localLock";
import { getLocalLockSettings } from "@fastchat/shared/e2ee/localLockSettings";
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

export interface MobileLocalLockState {
	enabled: boolean;
	locked: boolean;
}

export function useMobileLocalLock(
	activeToken: string | null,
): MobileLocalLockState {
	const [state, setState] = useState<MobileLocalLockState>({
		enabled: false,
		locked: false,
	});
	const hiddenAtRef = useRef<number | null>(null);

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
					setState({ enabled, locked: enabled && !isLocalLockUnlocked() });
				})
				.catch(() => undefined);
		};
		refresh();
		const off = onLocalLockChanged(refresh);
		const subscription = AppState.addEventListener("change", (next) => {
			if (next === "background" || next === "inactive") {
				hiddenAtRef.current = Date.now();
				return;
			}
			if (next !== "active") return;
			const hiddenAt = hiddenAtRef.current;
			hiddenAtRef.current = null;
			if (hiddenAt === null) return;
			void getLocalLockSettings()
				.then((settings) => {
					const elapsed = Date.now() - hiddenAt;
					if (
						settings.backgroundMs !== null &&
						elapsed >= settings.backgroundMs
					) {
						requestLocalLock(false);
					}
				})
				.catch(() => undefined);
		});
		return () => {
			alive = false;
			off();
			subscription.remove();
		};
	}, [activeToken]);

	return state;
}

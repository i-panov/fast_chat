import { getNetwork } from "@fastchat/shared/runtime";
import { useEffect, useSyncExternalStore } from "react";

function subscribeNetwork(listener: () => void): () => void {
	return getNetwork().onStatusChange(listener) ?? (() => {});
}

function getNetworkSnapshot(): boolean {
	return getNetwork().isOnline();
}

function getNetworkServerSnapshot(): boolean {
	return true;
}

export function useNetworkStatus(): boolean {
	return useSyncExternalStore(
		subscribeNetwork,
		getNetworkSnapshot,
		getNetworkServerSnapshot,
	);
}

export function useOnlineNotifications(onBackOnline: () => void): void {
	useEffect(() => {
		const network = getNetwork();
		const unsubscribe = network.onStatusChange(() => {
			if (network.isOnline()) onBackOnline();
		});
		return () => unsubscribe?.();
	}, [onBackOnline]);
}

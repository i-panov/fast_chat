import type { NetworkPort } from "@fastchat/shared/ports/platform";
export interface NetworkSource {
	fetchOnline(): Promise<boolean>;
	subscribe(listener: (online: boolean) => void): () => void;
}

export interface MobileNetworkPort extends NetworkPort {
	refresh(): Promise<void>;
}

export function createMobileNetwork(source: NetworkSource): MobileNetworkPort {
	// Until the first real connectivity report arrives, do not claim to be
	// online: an offline launch must show Offline and queue work instead of
	// pretending it can reach the server.
	let online = false;
	const statusListeners = new Set<(online: boolean) => void>();
	let initialized = false;

	function setOnline(next: boolean): void {
		if (online === next) return;
		online = next;
		for (const listener of statusListeners) listener(next);
	}

	function ensureSubscribed(): void {
		if (initialized) return;
		initialized = true;
		source.subscribe((next) => {
			setOnline(next);
		});
	}

	return {
		isOnline() {
			ensureSubscribed();
			return online;
		},
		onOnline(listener) {
			ensureSubscribed();
			let fired = false;
			const handler = (next: boolean) => {
				if (fired || !next) return;
				fired = true;
				statusListeners.delete(handler);
				listener();
			};
			statusListeners.add(handler);
			return () => statusListeners.delete(handler);
		},
		onStatusChange(listener) {
			ensureSubscribed();
			const handler = () => listener();
			statusListeners.add(handler);
			return () => statusListeners.delete(handler);
		},
		async refresh() {
			ensureSubscribed();
			setOnline(await source.fetchOnline());
		},
	};
}

import type { NetworkPort } from "@fastchat/shared/ports/platform";
export interface NetworkSource {
	fetchOnline(): Promise<boolean>;
	subscribe(listener: (online: boolean) => void): () => void;
}

export interface MobileNetworkPort extends NetworkPort {
	refresh(): Promise<void>;
}

export function createMobileNetwork(source: NetworkSource): MobileNetworkPort {
	let online = true;
	const statusListeners = new Set<(online: boolean) => void>();
	let initialized = false;

	function ensureSubscribed(): void {
		if (initialized) return;
		initialized = true;
		source.subscribe((next) => {
			online = next;
			for (const listener of statusListeners) listener(next);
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
			online = await source.fetchOnline();
		},
	};
}

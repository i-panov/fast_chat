import { registerPeriodicOutboxSync } from "./backgroundSync.ts";

// Browser-only wiring for the shared sync engine: service-worker wakeups,
// periodic sync and the pagehide background-sync request. Shared code exposes
// scheduleSync/registerBackgroundSync; the web entry point installs triggers
// and returns a cleanup function for tests/teardown.
export function installWebSyncTriggers(
	scheduleSync: () => void,
	registerBackgroundSync: () => void,
): () => void {
	let serviceWorker: ServiceWorkerContainer | null = null;
	let messageHandler: ((event: MessageEvent) => void) | null = null;
	if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
		serviceWorker = navigator.serviceWorker;
		messageHandler = (event: MessageEvent) => {
			if ((event.data as { type?: string } | null)?.type === "FASTCHAT_SYNC") {
				scheduleSync();
			}
		};
		serviceWorker.addEventListener("message", messageHandler);
		registerPeriodicOutboxSync();
	}
	let pagehideHandler: (() => void) | null = null;
	if (typeof window !== "undefined") {
		pagehideHandler = registerBackgroundSync;
		window.addEventListener("pagehide", pagehideHandler);
	}
	return () => {
		if (
			serviceWorker !== null &&
			messageHandler !== null &&
			typeof serviceWorker.removeEventListener === "function"
		) {
			serviceWorker.removeEventListener("message", messageHandler);
		}
		if (pagehideHandler !== null) {
			window.removeEventListener("pagehide", pagehideHandler);
		}
	};
}

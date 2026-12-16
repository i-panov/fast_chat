import type { BackgroundSyncPort } from "@fastchat/shared/ports/platform";

type BackgroundSyncRegistration = ServiceWorkerRegistration & {
	sync?: { register(tag: string): Promise<void> };
	periodicSync?: {
		register(tag: string, options: { minInterval: number }): Promise<void>;
	};
};

// Ask the browser to wake the worker when the connection returns, so queued
// operations leave even after the tab was closed. Browsers without the API
// (Safari, Firefox) simply keep the open-window path.
export const webBackgroundSync: BackgroundSyncPort = {
	register() {
		if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
			return;
		}
		void navigator.serviceWorker.ready
			.then((registration) => {
				const sync = (registration as BackgroundSyncRegistration).sync;
				return sync?.register("fastchat-outbox");
			})
			.catch(() => {});
	},
};

export function registerPeriodicOutboxSync(): void {
	if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
		return;
	}
	void navigator.serviceWorker.ready
		.then((registration) => {
			const periodic = (registration as BackgroundSyncRegistration)
				.periodicSync;
			return periodic?.register("fastchat-outbox", {
				minInterval: 15 * 60 * 1000,
			});
		})
		.catch(() => {});
}

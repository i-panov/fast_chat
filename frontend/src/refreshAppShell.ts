// Soft refresh without logout: clears what a new deployment replaces (HTTP
// cache, Cache Storage, the service worker side) and reloads, while tokens,
// encryption keys and IndexedDB history stay untouched. Unlike clearAllData
// the user stays signed in.

export async function refreshAppShell(): Promise<void> {
	try {
		if (typeof caches !== "undefined") {
			const names = await caches.keys();
			await Promise.all(names.map((name) => caches.delete(name)));
		}
	} catch {
		// Best effort: a failed delete must not block the reload below.
	}
	try {
		if ("serviceWorker" in navigator && navigator.serviceWorker.controller) {
			navigator.serviceWorker.controller.postMessage({
				type: "CLEAR_SW_CACHES",
			});
		}
	} catch {
		// Best effort: cache deletion above already covered the window side.
	}
	window.location.reload();
}

// Soft refresh without logout: drops the caches a new deployment replaces
// and reloads, while tokens, encryption keys and IndexedDB history stay
// untouched. Unlike clearAllData the user stays signed in.
//
// The workbox precache is deliberately kept: it is versioned per build and
// is the only thing that makes the shell work offline — wiping it would
// leave the app unable to load until the worker installs again. Fresh
// assets come from asking the worker to check for a new version, not from
// deleting its cache.

const VOLATILE_CACHE_RE = /file-cache|api-cache/;

export async function refreshAppShell(): Promise<void> {
	try {
		if (typeof caches !== "undefined") {
			const names = await caches.keys();
			await Promise.all(
				names
					.filter((name) => VOLATILE_CACHE_RE.test(name))
					.map((name) => caches.delete(name)),
			);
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
		// Ask the worker to look for a new deployment before reloading, so
		// the reload lands on the newest shell instead of the cached one.
		const registration = await navigator.serviceWorker.getRegistration?.();
		await registration?.update();
	} catch {
		// Best effort: cache deletion above already covered the window side.
	}
	window.location.reload();
}

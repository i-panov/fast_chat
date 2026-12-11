const NOTIFICATION_EVENT = "app:notification";

interface Notification {
	message: string;
	type: "error" | "info";
}

// Conversations already warned about older history needing a connection.
// Keyed by account + conversation so a switch re-arms the hint, and a second
// offline scroll does not toast again. Shared by the chat feed and the thread
// feed: one hint per conversation, not per scrolled list.
// The message is translated by the caller: this module must not import the
// i18n singleton, or test files asserting raw notification keys would observe
// a globally initialized translator instead.
const offlineHistoryHinted = new Set<string>();

export function notifyOfflineHistoryOnce(key: string, message: string): void {
	if (offlineHistoryHinted.has(key)) return;
	offlineHistoryHinted.add(key);
	emitNotification(message);
}

export function emitNotification(
	message: string,
	type: "error" | "info" = "error",
) {
	window.dispatchEvent(
		new CustomEvent(NOTIFICATION_EVENT, { detail: { message, type } }),
	);
}

export function onNotification(fn: (n: Notification) => void) {
	const handler = (e: Event) => {
		fn((e as CustomEvent<Notification>).detail);
	};
	window.addEventListener(NOTIFICATION_EVENT, handler);
	return () => window.removeEventListener(NOTIFICATION_EVENT, handler);
}

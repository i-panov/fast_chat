import { KEY_TAB_ID } from "@fastchat/shared/e2ee/tabId";
import type { EventsPort } from "@fastchat/shared/ports/events";

// Web events: local notifications stay window CustomEvents so existing UI
// listeners keep working; cross-tab notifications go through BroadcastChannel.
export const webEvents: EventsPort = {
	tabId: KEY_TAB_ID,
	emit(name, detail) {
		if (typeof window === "undefined") return;
		window.dispatchEvent(
			detail === undefined
				? new Event(name)
				: new CustomEvent(name, { detail }),
		);
	},
	on(name, listener) {
		if (typeof window === "undefined") return () => {};
		const handler = (event: Event) => {
			listener((event as CustomEvent<unknown>).detail);
		};
		window.addEventListener(name, handler);
		return () => window.removeEventListener(name, handler);
	},
	broadcast(name, detail) {
		if (typeof BroadcastChannel === "undefined") return;
		try {
			const channel = new BroadcastChannel(name);
			try {
				channel.postMessage(detail);
			} finally {
				channel.close();
			}
		} catch {
			// Best effort: local listeners already ran.
		}
	},
	onBroadcast(name, listener) {
		if (typeof BroadcastChannel === "undefined") return () => {};
		const channel = new BroadcastChannel(name);
		channel.onmessage = (event: MessageEvent<unknown>) => {
			listener(event.data);
		};
		return () => {
			channel.onmessage = null;
			channel.close();
		};
	},
};

import type { EventsPort } from "@fastchat/shared/ports/events";

// React Native has one app context: local events use an in-process bus and
// cross-tab broadcast hooks are no-ops (there are no sibling tabs).
export function createMobileEvents(tabId: string): EventsPort {
	const listeners = new Map<string, Set<(detail: unknown) => void>>();
	return {
		tabId,
		emit(name, detail) {
			for (const listener of listeners.get(name) ?? []) listener(detail);
		},
		on(name, listener) {
			const set = listeners.get(name) ?? new Set();
			set.add(listener);
			listeners.set(name, set);
			return () => {
				set.delete(listener);
				if (set.size === 0) listeners.delete(name);
			};
		},
		broadcast() {
			// No other RN contexts receive broadcasts.
		},
		onBroadcast() {
			return () => {};
		},
	};
}

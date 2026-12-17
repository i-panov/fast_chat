import type { LocksPort } from "@fastchat/shared/ports/locks";

// Mobile has a single JS runtime; an in-process queue serializes key
// operations just like the single-tab fallback on the web.
export function createMobileLocks(): LocksPort {
	const queues = new Map<string, Promise<void>>();
	return {
		hasNativeLocks() {
			return true;
		},
		withLock<T>(name: string, callback: () => Promise<T>): Promise<T> {
			const previous = queues.get(name) ?? Promise.resolve();
			const run = previous.catch(() => undefined).then(callback);
			queues.set(
				name,
				run.then(
					() => undefined,
					() => undefined,
				),
			);
			return run;
		},
	};
}

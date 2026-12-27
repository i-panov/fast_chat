import { KEY_TAB_ID } from "@fastchat/shared/e2ee/tabId";
import type { LocksPort } from "@fastchat/shared/ports/locks";

type KeyLockManager = {
	request<T>(name: string, callback: () => Promise<T>): Promise<T>;
};

// Web Locks is the only browser-level cross-tab serializer. Older iOS/WebView
// builds lack it; the fallback is a least-effort localStorage lease that
// serializes within the tab and best-effort across tabs.
const FALLBACK_LOCK_LEASE_MS = 10_000;
const FALLBACK_LOCK_POLL_MS = 25;
const fallbackLockQueues = new Map<string, Promise<void>>();
let webLocksWarned = false;

function locks(): KeyLockManager | undefined {
	if (typeof navigator === "undefined") return undefined;
	return (navigator as Navigator & { locks?: KeyLockManager }).locks;
}

function warnWebLocksMissing(): void {
	if (webLocksWarned) return;
	webLocksWarned = true;
	console.warn(
		"Web Locks API is unavailable: cross-tab key operations fall back to a weaker localStorage lease. Keep a single tab open while creating, rotating or restoring keys.",
	);
	try {
		window.dispatchEvent(new Event("fastchat-key-serialization-degraded"));
	} catch {
		// Non-browser environment (tests).
	}
}

interface FallbackLockRecord {
	owner?: string;
	expiresAt?: number;
}

function readFallbackLock(key: string): FallbackLockRecord | null {
	try {
		const raw = localStorage.getItem(key);
		if (raw === null) return null;
		const parsed = JSON.parse(raw) as unknown;
		return typeof parsed === "object" && parsed !== null ? parsed : null;
	} catch {
		return null;
	}
}

function removeFallbackLock(key: string, owner: string): void {
	try {
		if (readFallbackLock(key)?.owner === owner) localStorage.removeItem(key);
	} catch {
		// Storage blocked: the lease expires on its own.
	}
}

function randomToken(): string {
	if (
		typeof crypto !== "undefined" &&
		typeof crypto.randomUUID === "function"
	) {
		return crypto.randomUUID();
	}
	return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function writeFallbackLock(key: string, owner: string): void {
	try {
		localStorage.setItem(
			key,
			JSON.stringify({
				owner,
				expiresAt: Date.now() + FALLBACK_LOCK_LEASE_MS,
			}),
		);
	} catch {
		// Storage unavailable: in-tab serialization still applies.
	}
}

function renewFallbackLock(key: string, owner: string): boolean {
	const held = readFallbackLock(key);
	if (held?.owner !== owner) return false;
	writeFallbackLock(key, owner);
	return true;
}

async function acquireFallbackLock(name: string): Promise<() => void> {
	warnWebLocksMissing();
	const key = `fastchat.lock.${name}`;
	const owner = `${KEY_TAB_ID}:${randomToken()}`;
	const deadline = Date.now() + FALLBACK_LOCK_LEASE_MS * 3;
	for (;;) {
		const held = readFallbackLock(key);
		const free =
			held === null ||
			typeof held.expiresAt !== "number" ||
			held.expiresAt <= Date.now() ||
			held.owner === owner;
		if (free) {
			writeFallbackLock(key, owner);
			if (readFallbackLock(key)?.owner === owner) {
				return () => removeFallbackLock(key, owner);
			}
		}
		if (Date.now() >= deadline) {
			// Fail closed: running a key/backup critical section without the
			// lock could race another tab and overwrite key material.
			throw new Error(
				`could not acquire fallback lock "${name}" within ${FALLBACK_LOCK_LEASE_MS * 3} ms`,
			);
		}
		await new Promise<void>((resolve) => {
			setTimeout(resolve, FALLBACK_LOCK_POLL_MS);
		});
	}
}

function withFallbackLock<T>(
	name: string,
	callback: () => Promise<T>,
): Promise<T> {
	const previous = fallbackLockQueues.get(name) ?? Promise.resolve();
	const run = previous.then(async () => {
		const release = await acquireFallbackLock(name);
		const key = `fastchat.lock.${name}`;
		const owner = readFallbackLock(key)?.owner;
		// Renew the lease while the callback runs: slow KDF/network work used
		// to outlive the 10s lease and let a second tab enter the section.
		const renewal =
			owner === undefined
				? null
				: setInterval(
						() => {
							if (!renewFallbackLock(key, owner)) {
								if (renewal !== null) clearInterval(renewal);
							}
						},
						Math.max(250, Math.floor(FALLBACK_LOCK_LEASE_MS / 3)),
					);
		try {
			return await callback();
		} finally {
			if (renewal !== null) clearInterval(renewal);
			release();
		}
	});
	fallbackLockQueues.set(
		name,
		run.then(
			() => undefined,
			() => undefined,
		),
	);
	return run;
}

export const webLocks: LocksPort = {
	hasNativeLocks() {
		return typeof locks()?.request === "function";
	},
	withLock(name, callback) {
		const manager = locks();
		if (manager === undefined) return withFallbackLock(name, callback);
		return manager.request(name, callback);
	},
};

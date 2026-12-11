// Ids deleted by a tombstone while a send for them was still queued. The
// outbox consults this set so a retry after the deletion cannot resurrect the
// message on the server (and for every other participant).
//
// An in-memory Set alone is invisible to other tabs and dies on reload, so
// every mark is also persisted to the account's meta store; the Set is just
// a synchronous read cache for the outbox guard. Both drain paths hydrate
// the cache before consulting it (tab: first tick per account; worker:
// every Background Sync run), and account switches clear it.
import { metaRepo } from "../../db/metaRepo.ts";

const TOMBSTONES_KEY = "tombstones.v1";

const localTombstones = new Set<string>();
let hydratedFor: string | null = null;

async function persistTombstones(): Promise<void> {
	await metaRepo.setNoNotify(TOMBSTONES_KEY, [...localTombstones]);
}

export async function markLocalTombstone(messageId: string): Promise<void> {
	localTombstones.add(messageId);
	await persistTombstones();
}

export function isLocallyTombstoned(messageId: string): boolean {
	return localTombstones.has(messageId);
}

// hydrateTombstones replaces the cache with the persisted set of the given
// account. Callers pass the pinned account key (never "whichever account is
// active now") so a switch mid-flight cannot mix tombstones across accounts.
export async function hydrateTombstones(accountKey: string): Promise<void> {
	if (hydratedFor === accountKey) return;
	const stored: unknown = await metaRepo.getFor(accountKey, TOMBSTONES_KEY);
	localTombstones.clear();
	if (Array.isArray(stored)) {
		for (const id of stored) {
			if (typeof id === "string") localTombstones.add(id);
		}
	}
	hydratedFor = accountKey;
}

// Account switches must not leak tombstones into another account. The next
// tick (or worker run) rehydrates for its own pinned key.
export function resetLocalTombstones(): void {
	localTombstones.clear();
	hydratedFor = null;
}

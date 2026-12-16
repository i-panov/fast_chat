import type { StoredAccount } from "../types/session.ts";

// Union by user id for concurrent multi-tab writes: the token is a rotating
// field, not an identity. Incoming wins on field conflicts (fresher refresh).
export function mergeAccounts(
	current: StoredAccount[],
	incoming: StoredAccount[],
): StoredAccount[] {
	const byUser = new Map(current.map((a) => [a.user.id, a] as const));
	for (const a of incoming) byUser.set(a.user.id, a);
	return [...byUser.values()];
}

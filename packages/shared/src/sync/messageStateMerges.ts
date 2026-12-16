import { getStorage } from "../runtime.ts";
import type { ReactionSummary } from "../types/api.ts";

// Shared merge logic for reactions and read receipts, used by both the SSE
// handlers and the sync delta applier. The transactional write itself is a
// host port operation because a row can live in either message store and
// both must be updated atomically (IndexedDB transaction / SQL transaction).
export function appendReader(
	existing: string[] | undefined,
	readerId: string,
): string[] {
	if (existing?.includes(readerId) === true) return existing;
	return [...(existing ?? []), readerId];
}

export async function applyReadState(
	messageId: string,
	readerId: string,
): Promise<void> {
	await getStorage().applyReadState(messageId, readerId);
}

export async function applyViewCount(
	messageId: string,
	viewCount: number,
): Promise<void> {
	await getStorage().applyViewCount(messageId, viewCount);
}

export async function applyReactionsState(
	messageId: string,
	reactions: ReactionSummary[],
): Promise<void> {
	await getStorage().applyReactionsState(messageId, reactions);
}

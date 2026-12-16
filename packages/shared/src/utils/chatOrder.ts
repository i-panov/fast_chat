import type { Chat } from "../types/api.ts";

function timeOf(value: string | undefined): number {
	if (value === undefined) return 0;
	const parsed = Date.parse(value);
	return Number.isNaN(parsed) ? 0 : parsed;
}

// compareChats orders the list the way a messenger does: pinned chats first
// (the most recently pinned on top), then by the last activity of the chat.
// The self chat gets no special place: it is pinned or sorted like any other.
export function compareChats(a: Chat, b: Chat): number {
	const aPinnedAt = timeOf(a.pinnedAt ?? undefined);
	const bPinnedAt = timeOf(b.pinnedAt ?? undefined);
	const aPinned = aPinnedAt > 0;
	const bPinned = bPinnedAt > 0;

	if (aPinned !== bPinned) return aPinned ? -1 : 1;
	if (aPinned && bPinned && aPinnedAt !== bPinnedAt) {
		return bPinnedAt - aPinnedAt;
	}

	const aActivity = timeOf(a.lastMessage?.createdAt ?? a.createdAt);
	const bActivity = timeOf(b.lastMessage?.createdAt ?? b.createdAt);
	if (aActivity !== bActivity) return bActivity - aActivity;

	return a.id.localeCompare(b.id);
}

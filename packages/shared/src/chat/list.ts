import { chatsRepo } from "../repositories.ts";
import { getActiveAccountKey } from "../storage.ts";
import type { Chat } from "../types/api.ts";
import { stripMeta } from "../utils/helpers.ts";

export interface ChatsSnapshot {
	accountKey: string | null;
	chats: Chat[];
}

export async function loadChatsSnapshot(): Promise<ChatsSnapshot> {
	const accountKey = getActiveAccountKey();
	const rows = await chatsRepo.getAll();
	return { accountKey, chats: rows.map(stripMeta) };
}

// chatsForAccount hides a live-query snapshot read from another account (or
// the pre-account database) until the matching read lands.
export function chatsForAccount(
	snapshot: ChatsSnapshot | undefined,
	accountKey: string | null,
): Chat[] {
	return snapshot !== undefined && snapshot.accountKey === accountKey
		? snapshot.chats
		: [];
}

export function reconcileActiveChatId(
	activeChatId: string | null,
	activeChat: Chat | undefined,
): string | null {
	return activeChat === undefined && activeChatId !== null
		? null
		: activeChatId;
}

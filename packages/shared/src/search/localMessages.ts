import {
	getMyKeyPair,
	hasLocalLock,
	isLocalLockUnlocked,
} from "../e2ee/keys.ts";
import { decryptMessage } from "../e2ee/message.ts";
import { chatsRepo, messagesRepo } from "../repositories.ts";
import { getActiveAccountKey } from "../storage.ts";
import type { Chat, Message } from "../types/api.ts";

const MIN_QUERY = 2;
const MAX_RESULTS = 50;

export interface MessageSearchResult {
	chatId: string;
	chatTitle: string;
	message: Message;
}

export type LocalMessageSearchOutcome =
	| { status: "ok"; results: MessageSearchResult[] }
	| { status: "cancelled" | "locked" | "skipped" };

export interface LocalMessageSearchOptions {
	titleFor: (chat: Chat, ownerId: string) => string;
	isCancelled?: () => boolean;
	minQuery?: number;
	maxResults?: number;
}

// Decrypts the active account's cached history and filters messages by text.
// The caller owns debounce/loading/state and drops results if the account or
// local lock changes; this function checks those guards between awaits too.
export async function searchLocalMessages(
	ownerId: string,
	rawQuery: string,
	options: LocalMessageSearchOptions,
): Promise<LocalMessageSearchOutcome> {
	const trimmed = rawQuery.trim().toLowerCase();
	const minQuery = options.minQuery ?? MIN_QUERY;
	const maxResults = options.maxResults ?? MAX_RESULTS;
	const cancelled = () => options.isCancelled?.() === true;
	if (trimmed.length < minQuery) return { status: "skipped" };
	if (getActiveAccountKey() !== ownerId) return { status: "cancelled" };

	const [chats, stored] = await Promise.all([
		chatsRepo.getAll(),
		messagesRepo.getAll(),
	]);
	if (cancelled() || getActiveAccountKey() !== ownerId) {
		return { status: "cancelled" };
	}
	const titles = new Map(
		chats.map((chat) => [chat.id, options.titleFor(chat, ownerId)]),
	);
	const key = await getMyKeyPair();
	if (cancelled() || getActiveAccountKey() !== ownerId) {
		return { status: "cancelled" };
	}
	if ((await hasLocalLock()) && !isLocalLockUnlocked()) {
		return { status: "locked" };
	}
	const results: MessageSearchResult[] = [];
	for (const row of stored) {
		if (cancelled() || getActiveAccountKey() !== ownerId) {
			return { status: "cancelled" };
		}
		if (row.status === "deleted") continue;
		const message = await decryptMessage(row, ownerId, key);
		if (message.undecryptable === true) continue;
		if (!message.text.toLowerCase().includes(trimmed)) continue;
		results.push({
			chatId: message.chatId,
			chatTitle: titles.get(message.chatId) ?? message.chatId,
			message,
		});
		if (results.length >= maxResults) break;
	}
	if (cancelled() || getActiveAccountKey() !== ownerId) {
		return { status: "cancelled" };
	}
	if ((await hasLocalLock()) && !isLocalLockUnlocked()) {
		return { status: "locked" };
	}
	return { status: "ok", results };
}

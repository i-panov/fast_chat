import { ApiError, pinChat, unpinChat } from "../api/index.ts";
import { chatsRepo, outboxRepo } from "../repositories.ts";
import { getCrypto, getNetwork, getNotifications } from "../runtime.ts";
import { scheduleSync } from "../sync/syncEngine.ts";
import type { Chat } from "../types/api.ts";

const PIN_LIMIT_RE = /limit|too many/i;

export function isPinLimitError(error: unknown): boolean {
	if (!(error instanceof ApiError)) return false;
	if (error.status === 409) return true;
	return PIN_LIMIT_RE.test(`${error.code ?? ""} ${error.message}`);
}

// toggleChatPin optimistically flips the per-user pin and queues the operation
// offline. A terminal refusal reverts the row and reports the failure.
export async function toggleChatPin(token: string, chat: Chat): Promise<void> {
	const wasPinned = chat.pinnedAt != null;
	const previous = chat.pinnedAt ?? null;
	await chatsRepo.setPinnedAt(
		chat.id,
		wasPinned ? null : new Date().toISOString(),
	);
	try {
		if (getNetwork().isOnline()) {
			await (wasPinned ? unpinChat(token, chat.id) : pinChat(token, chat.id));
		} else {
			await outboxRepo.enqueue({
				kind: "chatPin",
				opId: getCrypto().randomUUID(),
				chatId: chat.id,
				pinned: !wasPinned,
				previousPinnedAt: previous,
				createdAt: new Date().toISOString(),
				attempts: 0,
			});
			scheduleSync();
		}
	} catch (error) {
		await chatsRepo.setPinnedAt(chat.id, previous);
		getNotifications().notify(
			isPinLimitError(error) ? "chat.pinLimitReached" : "chat.pinFailed",
		);
	}
}

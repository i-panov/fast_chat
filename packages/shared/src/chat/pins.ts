import { getPinnedMessages, pinMessage, unpinMessage } from "../api/index.ts";
import { chatsRepo, outboxRepo } from "../repositories.ts";
import { getCrypto, getNetwork } from "../runtime.ts";
import { scheduleSync } from "../sync/syncEngine.ts";
import type { Chat, Message } from "../types/api.ts";

export async function loadPinnedMessages(
	token: string,
	chatId: string,
): Promise<Message[]> {
	const result = await getPinnedMessages(token, chatId);
	return result.messages;
}

export async function togglePinnedMessage(params: {
	token: string;
	chat: Chat;
	chatId: string;
	messageId: string;
}): Promise<void> {
	const { token, chat, chatId, messageId } = params;
	const pinned = chat.pinnedMessageIds?.includes(messageId) === true;
	if (!getNetwork().isOnline()) {
		await outboxRepo.enqueue({
			kind: "pin",
			opId: getCrypto().randomUUID(),
			chatId,
			messageId,
			pinned: !pinned,
			previousPinned: pinned,
			createdAt: new Date().toISOString(),
			attempts: 0,
		});
		scheduleSync();
	} else if (pinned) {
		await unpinMessage(token, chatId, messageId);
	} else {
		await pinMessage(token, chatId, messageId);
	}
	const current = chat.pinnedMessageIds ?? [];
	const next = pinned
		? current.filter((id) => id !== messageId)
		: [messageId, ...current];
	await chatsRepo.upsert({ ...chat, pinnedMessageIds: next });
}

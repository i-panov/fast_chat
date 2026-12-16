import { createThread, getThreads } from "../api/index.ts";
import type { KeyPair } from "../e2ee/crypto.ts";
import { decryptMessageContent } from "../e2ee/message.ts";
import { threadsRepo } from "../repositories.ts";
import { getNotifications } from "../runtime.ts";
import { getActiveAccountKey } from "../storage.ts";
import type { Thread } from "../types/api.ts";

// decryptMessageContentSafe resolves a parent preview. A payload without v3
// content is not renderable and is reported as undecryptable by the caller.
export async function decryptMessageContentSafe(
	parent: {
		text: string;
		encryptedPayload?: string;
		location?: { lat: number; lng: number };
	},
	userId: string,
	key: KeyPair,
): Promise<string> {
	const content = await decryptMessageContent(parent, userId, key);
	if (content === null) throw new Error("undecryptable content");
	return content.text;
}

export function fetchThreadsFromServer(
	token: string,
	chatId: string,
): Promise<void> {
	const accountKey = getActiveAccountKey();
	return getThreads(token, chatId).then(({ threads: ts }) => {
		// The account may have switched while the request was in flight: the
		// rows belong to the old account's cache.
		if (getActiveAccountKey() !== accountKey) return;
		if (ts.length > 0) {
			void threadsRepo.upsertMany(ts);
		}
	});
}

// Builds the local thread row for an offline create. The thread id is the
// parent message id (server-derived natural key), so the replayed op adopts
// exactly this row: no reconcile pass is needed when the server confirms it.
export function optimisticThreadRow(
	cId: string,
	messageId: string,
	parent: { text?: string; fromNick?: string } | undefined,
): Thread {
	return {
		id: messageId,
		chatId: cId,
		parentMessageId: messageId,
		parentMessageText: parent?.text ?? "",
		parentMessageFrom: parent?.fromNick ?? "",
		createdAt: new Date().toISOString(),
		messageCount: 0,
	};
}

// Online half of createThread: create on the server, adopting the existing
// thread on a 409 replay instead of failing it. Kept outside the hook so
// useThreads stays under the size budget.
export async function adoptOrCreateThread(
	token: string,
	chatId: string,
	messageId: string,
	setActiveThreadId: (id: string) => void,
): Promise<void> {
	try {
		const { thread } = await createThread(token, chatId, messageId);
		await threadsRepo.upsert(thread);
		setActiveThreadId(thread.id);
	} catch {
		try {
			const { threads: ts } = await getThreads(token, chatId);
			const existing = ts.find((t) => t.parentMessageId === messageId);
			if (existing) {
				await threadsRepo.upsert(existing);
				setActiveThreadId(existing.id);
				return;
			}
		} catch {
			/* ignore */
		}
		getNotifications().notify("error.createThread");
	}
}

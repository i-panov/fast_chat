import { markMessagesRead } from "../api/index.ts";
import {
	chatsRepo,
	messagesRepo,
	outboxRepo,
	threadMessagesRepo,
} from "../repositories.ts";
import { getCrypto, getNetwork } from "../runtime.ts";
import { extractRetryAfterMs } from "../sync/outbox/outboxProcessor.ts";
import { scheduleSync } from "../sync/syncEngine.ts";

const DEBOUNCE_MS = 300;
const CLIENT_ERROR_RE = /http 4\d\d/i;
const RATE_LIMIT_RE = /http 429/i;
const MAX_BATCH_SIZE = 50;

export interface ReadStatusOptions {
	token: string | undefined;
	chatId: string | null;
	userId: string | undefined;
	isInThread?: boolean;
}

// ReadStatusController batches visible-message read receipts, debounces them
// and persists queued receipts offline. The React hook only owns its
// lifecycle (configure on render, dispose on unmount).
export class ReadStatusController {
	private options: ReadStatusOptions;
	private pending = new Set<string>();
	private timer: ReturnType<typeof setTimeout> | null = null;
	private nextAllowedFlush = 0;

	constructor(options: ReadStatusOptions) {
		this.options = options;
	}

	configure(options: ReadStatusOptions): void {
		const previous = this.options;
		const identityChanged =
			previous.token !== options.token ||
			previous.chatId !== options.chatId ||
			previous.userId !== options.userId ||
			previous.isInThread !== options.isInThread;
		this.options = options;
		if (!identityChanged) return;
		// Pending receipts belong to the previous account/chat/token. Never let
		// an old debounce timer flush them with the new identity.
		if (this.timer !== null) {
			clearTimeout(this.timer);
			this.timer = null;
		}
		this.pending.clear();
		this.nextAllowedFlush = 0;
	}

	markVisibleAsRead(messageIds: string[]): void {
		const { userId, chatId } = this.options;
		if (userId === undefined || chatId === null) return;

		for (const id of messageIds) {
			this.pending.add(id);
		}

		if (this.pending.size >= MAX_BATCH_SIZE) {
			void this.flush();
		} else {
			this.scheduleFlush();
		}
	}

	private scheduleFlush(): void {
		if (this.timer !== null) {
			clearTimeout(this.timer);
		}
		const wait = Math.max(DEBOUNCE_MS, this.nextAllowedFlush - Date.now());
		this.timer = setTimeout(() => {
			void this.flush();
		}, wait);
	}

	async flush(): Promise<void> {
		const { token, chatId, userId, isInThread } = this.options;
		if (this.pending.size === 0) return;
		if (token === undefined || chatId === null || userId === undefined) return;

		const messageIds = Array.from(this.pending).slice(0, MAX_BATCH_SIZE);
		for (const id of messageIds) {
			this.pending.delete(id);
		}

		if (!getNetwork().isOnline()) {
			await outboxRepo.enqueue({
				kind: "read",
				opId: getCrypto().randomUUID(),
				chatId,
				messageIds,
				createdAt: new Date().toISOString(),
				attempts: 0,
			});
			if (isInThread === true) {
				await threadMessagesRepo.markAsRead(messageIds, chatId);
			} else {
				await messagesRepo.markAsRead(messageIds, chatId);
			}
			await chatsRepo.setUnread(chatId, 0);
			scheduleSync();
			if (this.pending.size > 0) {
				this.scheduleFlush();
			}
			return;
		}

		try {
			await markMessagesRead(token, chatId, messageIds);
			if (isInThread === true) {
				await threadMessagesRepo.markAsRead(messageIds, chatId);
			} else {
				await messagesRepo.markAsRead(messageIds, chatId);
			}
			await chatsRepo.setUnread(chatId, 0);
			scheduleSync();
			if (this.pending.size > 0) {
				this.scheduleFlush();
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : "";
			if (CLIENT_ERROR_RE.test(message) && !RATE_LIMIT_RE.test(message)) {
				return;
			}
			for (const id of messageIds) {
				this.pending.add(id);
			}
			const retryAfterMs = extractRetryAfterMs(err);
			this.nextAllowedFlush =
				Date.now() + (retryAfterMs === null ? 5000 : retryAfterMs);
			this.scheduleFlush();
		}
	}

	dispose(): void {
		if (this.timer !== null) {
			clearTimeout(this.timer);
			this.timer = null;
		}
		if (this.pending.size > 0) {
			void this.flush();
		}
	}
}

export { DEBOUNCE_MS as READ_STATUS_DEBOUNCE_MS, MAX_BATCH_SIZE };

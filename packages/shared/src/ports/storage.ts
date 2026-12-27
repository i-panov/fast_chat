import type { ReactionSummary } from "../types/api.ts";
import type {
	ChatsRepoPort,
	MessagesRepoPort,
	OptimisticStoreName,
	OptimisticTxPort,
	OutboxRepoPort,
	PendingBlobsRepoPort,
	ThreadMessagesRepoPort,
	ThreadsRepoPort,
} from "./repositories.ts";

export interface MetaRepoPort {
	get(key: string): Promise<unknown>;
	getFor(accountKey: string, key: string): Promise<unknown>;
	set(key: string, value: unknown): Promise<void>;
	setNoNotify(key: string, value: unknown): Promise<void>;
	setNoNotifyFor(
		accountKey: string,
		key: string,
		value: unknown,
	): Promise<void>;
	deleteManyFor(accountKey: string, keys: string[]): Promise<void>;
	getLastSyncedAt(): Promise<string | null>;
	setLastSyncedAt(value: string): Promise<void>;
}

export interface BackgroundSession {
	token: string;
	accountKey: string;
}

export interface StoragePort {
	readonly meta: MetaRepoPort;
	readonly chats: ChatsRepoPort;
	readonly messages: MessagesRepoPort;
	readonly threadMessages: ThreadMessagesRepoPort;
	readonly threads: ThreadsRepoPort;
	readonly outbox: OutboxRepoPort;
	readonly pendingBlobs: PendingBlobsRepoPort;
	/** Account key whose database is currently active (null before login). */
	getActiveAccountKey(): string | null;
	setActiveAccountKey(key: string | null): void;
	readBackgroundSession(): Promise<BackgroundSession | null>;
	clearBackgroundSession(): Promise<void>;
	/** Run a readwrite transaction and commit/abort it as a unit. */
	runReadWriteTx<T>(
		stores: OptimisticStoreName[],
		fn: (tx: OptimisticTxPort) => Promise<T>,
	): Promise<T>;
	/**
	 * Atomic merge across both message stores (messages + threadMessages):
	 * append readerId to readBy once, promote deliveryStatus to "read", bump
	 * _updatedAt on changed rows, commit, then notify live queries.
	 */
	applyReadState(
		messageId: string,
		readerId: string,
		chatId?: string,
	): Promise<void>;
	/**
	 * Monotonic view counter across both message stores: ignore a value not
	 * greater than the stored counter (no write, no _updatedAt bump), otherwise
	 * store it with a fresh _updatedAt, commit, then notify.
	 */
	applyViewCount(
		messageId: string,
		viewCount: number,
		chatId?: string,
	): Promise<void>;
	/**
	 * Replace the reaction aggregate in both message stores, skipping rows with
	 * status "deleted"; update _updatedAt on changed rows, commit, then notify.
	 */
	applyReactionsState(
		messageId: string,
		reactions: ReactionSummary[],
		chatId?: string,
	): Promise<void>;
}

export interface ChangesPort {
	/** Wake live queries after a local write (no-op for the port itself). */
	notify(): void;
}

export interface SessionPort {
	/** Token for the active account, used by background/async key checks. */
	getActiveToken(): Promise<string | null>;
}

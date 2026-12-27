import {
	messagesRepo,
	outboxRepo,
	threadMessagesRepo,
} from "../repositories.ts";
import { getBackgroundSync, getLocks, getNetwork } from "../runtime.ts";
import { getActiveAccountKey, metaRepo } from "../storage.ts";
import { applyDelta, maxSyncRounds, pullDelta } from "./deltaApplier.ts";
import { replayPendingChatIntents } from "./outbox/chatIntents.ts";
import {
	extractRetryAfterMs,
	type OutboxResult,
	processOutbox,
} from "./outbox/outboxProcessor.ts";
import {
	hydrateTombstones,
	resetLocalTombstones,
} from "./outbox/tombstones.ts";

export type SyncState = "idle" | "syncing" | "error";

type Listener = (state: SyncState) => void;

const HTTP_STATUS_RE = /^http (\d{3})\b/;

const listeners = new Set<Listener>();
let currentState: SyncState = "idle";
let lastError: unknown = null;

let running = false;
let scheduled = false;
const debounceMs = 1000;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

// Retry state for transient sync failures. The timer is tracked so it can
// be cancelled on account/token change instead of firing into a foreign
// account's database; the attempt counter drives exponential backoff.
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let onlineListenerArmed = false;
let retryAttempt = 0;
const RETRY_BASE_MS = 5000;
const RETRY_MAX_MS = 60_000;
const RETRY_JITTER_MS = 1000;

// In-flight delta fetch, abortable when the account changes mid-flight.
let inFlightController: AbortController | null = null;

// Parked continuation of a tick that hit maxSyncRounds. The keyset cursor is
// (updated_at, id); without the id a group of rows sharing one timestamp is
// re-read from its start on every tick.
let parkedCursor: { since: string; sinceId: string } | null = null;

// A page that keeps failing at the same cursor is a poisoned row or a
// deterministic error, not a network blip. After a few attempts surface it
// instead of reporting "idle" forever.
const MAX_SAME_CURSOR_FAILURES = 3;
let failureCursor: string | null = null;
let failureCount = 0;
let activeSyncCursor: string | null = null;

function clearRetryTimer(): void {
	if (retryTimer !== null) {
		clearTimeout(retryTimer);
		retryTimer = null;
	}
}

function retryDelayMs(retryAfterMs: number | null): number {
	// An explicit Retry-After from the server is honoured exactly;
	// otherwise back off exponentially with jitter.
	if (retryAfterMs !== null) return retryAfterMs;
	const backoff = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** retryAttempt);
	retryAttempt += 1;
	return backoff + Math.random() * RETRY_JITTER_MS;
}

function setState(next: SyncState) {
	if (currentState === next) return;
	currentState = next;
	for (const l of listeners) l(next);
}

export function getSyncState(): SyncState {
	return currentState;
}

export function getLastSyncError(): unknown {
	return lastError;
}

export function subscribeSyncState(fn: Listener): () => void {
	listeners.add(fn);
	return () => {
		listeners.delete(fn);
	};
}

// Ask the host to wake the worker when the connection returns, so queued
// operations leave even after the tab was closed. Hosts without background
// sync (or a foreground-only mobile app) treat this as a no-op.
export function registerBackgroundSync(): void {
	getBackgroundSync().register();
}

export function scheduleSync(): void {
	if (!getNetwork().isOnline()) {
		registerBackgroundSync();
	}
	if (debounceTimer !== null) clearTimeout(debounceTimer);
	debounceTimer = setTimeout(() => {
		debounceTimer = null;
		void runSync();
	}, debounceMs);
}

function scheduleTransientRetry(retryAfterMs: number | null): void {
	const accountKey = getActiveAccountKey();
	clearRetryTimer();
	retryTimer = setTimeout(() => {
		retryTimer = null;
		// The account may have changed while waiting: do not sync a
		// foreign database with a stale tick.
		if (getActiveAccountKey() !== accountKey) return;
		void runSync();
	}, retryDelayMs(retryAfterMs));
}

export async function runSync(): Promise<void> {
	if (running) {
		scheduled = true;
		return;
	}

	running = true;
	setState("syncing");
	try {
		const outbox = await processOutboxAndPull();
		if (!outbox.completed) {
			// The queue paused on a transient failure. That is not a
			// successful tick: keep the retry timer armed instead of
			// clearing the backoff and leaving the op queued forever.
			lastError = null;
			setState("idle");
			scheduleTransientRetry(outbox.retryAfterMs);
			return;
		}
		lastError = null;
		retryAttempt = 0;
		clearRetryTimer();
		failureCursor = null;
		failureCount = 0;
		setState("idle");
		// The delta was parked at the continuation (maxSyncRounds): schedule
		// the next tick now, otherwise history stops silently until some
		// unrelated event (SSE, online transition) triggers a sync.
		if (outbox.hasMore === true) scheduleSync();
	} catch (err) {
		const cursor = activeSyncCursor;
		if (failureCursor === cursor) {
			failureCount += 1;
		} else {
			failureCursor = cursor;
			failureCount = 1;
		}
		if (isTransientSyncError(err) && failureCount < MAX_SAME_CURSOR_FAILURES) {
			// Transient failures (429 rate limiting, 5xx, network) must
			// not flip the UI to a permanent "error" state. Back off
			// (honouring Retry-After when present) and retry; the next
			// successful tick clears the state.
			lastError = null;
			setState("idle");
			scheduleTransientRetry(extractRetryAfterMs(err));
		} else {
			if (isTransientSyncError(err)) {
				console.error(
					"sync failing repeatedly at the same cursor",
					cursor,
					err,
				);
			} else {
				console.error("sync failed", err);
			}
			lastError = err;
			setState("error");
			// Keep retrying with backoff so a transient outage can recover,
			// but the state stays "error" until a tick succeeds.
			scheduleTransientRetry(extractRetryAfterMs(err));
		}
	} finally {
		running = false;
		if (scheduled) {
			scheduled = false;
			void runSync();
		}
	}
}

function isTransientSyncError(err: unknown): boolean {
	if (err instanceof Error) {
		if (
			err.name === "DataError" ||
			err.name === "ConstraintError" ||
			err.name === "DataCloneError"
		) {
			return false;
		}
		const msg = err.message.toLowerCase();
		if (msg === "unauthorized") return false;
		const statusMatch = HTTP_STATUS_RE.exec(msg);
		if (statusMatch !== null) {
			const code = Number(statusMatch[1]);
			// 429 Too Many Requests and 5xx are transient; other 4xx are
			// definitive (bad request, forbidden, not found, ...).
			return code >= 500 || code === 429;
		}
		// Network errors (fetch failed, DNS, ...) are transient.
		return true;
	}
	return true;
}

// SyncTickResult extends the outbox outcome with the delta continuation flag.
type SyncTickResult = OutboxResult & { hasMore?: boolean };

function processOutboxAndPull(): Promise<SyncTickResult> {
	if (getLocks().hasNativeLocks()) {
		const accountKey = getActiveAccountKey();
		return getLocks().withLock(`fastchat-sync:${accountKey}`, () =>
			processOutboxAndPullUnlocked(),
		);
	}
	return processOutboxAndPullUnlocked();
}

async function processOutboxAndPullUnlocked(): Promise<SyncTickResult> {
	const token = currentToken();
	if (token === null) return { completed: true, retryAfterMs: null };
	// Capture the account up front: getDB() resolves the database lazily,
	// so an in-flight sync must not apply a foreign delta after a switch.
	const accountKey = getActiveAccountKey();
	if (accountKey !== null) {
		// The tombstone cache is per-account and a tab restart wipes it:
		// hydrate from the pinned account before the outbox guard below
		// (or the offline early-return) runs.
		await hydrateTombstones(accountKey);
	}

	if (!getNetwork().isOnline()) {
		// Offline: don't try to push or pull. Re-plan on the next online
		// event so the outbox does not hang when the transition was missed.
		// One shared listener: every offline tick would otherwise stack
		// another subscription and burst N scheduleSync calls on reconnect.
		if (!onlineListenerArmed) {
			onlineListenerArmed = true;
			let unsubscribe: (() => void) | null = null;
			let fired = false;
			unsubscribe = getNetwork().onOnline(() => {
				fired = true;
				onlineListenerArmed = false;
				unsubscribe?.();
				unsubscribe = null;
				scheduleSync();
			});
			if (unsubscribe === null) {
				onlineListenerArmed = false;
			} else if (fired) {
				unsubscribe();
				unsubscribe = null;
			}
		}
		return { completed: true, retryAfterMs: null };
	}

	// Honest-UX intents (createChat, avatar) replay first: they are not
	// outbox ops, and the management ops below may target the chats they
	// create. A transient failure throws and the tick backs off with the
	// intent still queued; a terminal refusal drops the intent with a toast
	// and the tick continues.
	await replayPendingChatIntents(token, accountKey);
	if (getActiveAccountKey() !== accountKey) {
		return { completed: true, retryAfterMs: null };
	}

	const outbox = await processOutbox(token);
	if (getActiveAccountKey() !== accountKey) {
		return { completed: true, retryAfterMs: null };
	}

	const since = await metaRepo.getLastSyncedAt();
	if (getActiveAccountKey() !== accountKey) {
		return { completed: true, retryAfterMs: null };
	}
	activeSyncCursor = since;

	// Page through the delta: one response is bounded server-side, and
	// NextSince points at the continuation. Pages apply as they arrive
	// (bounded memory); every application is idempotent, so the overlap
	// at the cursor is harmless. The persistent cursor advances only when
	// the delta is completely drained; a failure or a closed tab mid-loop
	// must restart from the old cursor, not jump over the continuation.
	const controller = new AbortController();
	inFlightController = controller;
	let cursor: string | null = since;
	let cursorID =
		parkedCursor !== null && parkedCursor.since === since
			? parkedCursor.sinceId
			: "";
	try {
		for (let round = 0; ; round++) {
			const delta = await pullDelta(
				token,
				cursor,
				controller.signal,
				undefined,
				cursorID,
			);
			if (getActiveAccountKey() !== accountKey) {
				return { completed: true, retryAfterMs: null };
			}
			await applyDelta(delta, accountKey);
			if (getActiveAccountKey() !== accountKey) {
				return { completed: true, retryAfterMs: null };
			}
			const next = delta.nextSince ?? null;
			if (next === null) {
				// A complete drain may advance to serverNow. Page-level
				// serverNow would skip the unapplied continuation.
				parkedCursor = null;
				await metaRepo.setLastSyncedAt(delta.serverNow);
				break;
			}
			if (round + 1 >= maxSyncRounds) {
				// Park at the continuation and let the caller schedule the next
				// tick immediately; the boundary tail redelivers idempotently.
				parkedCursor = { since: next, sinceId: delta.nextSinceId ?? "" };
				await metaRepo.setLastSyncedAt(next);
				return {
					completed: outbox.completed,
					retryAfterMs: outbox.retryAfterMs,
					hasMore: true,
				};
			}
			cursor = next;
			cursorID = delta.nextSinceId ?? "";
		}
	} finally {
		if (inFlightController === controller) inFlightController = null;
	}

	// The delta is pulled even when the outbox paused on a transient error:
	// receiving history and reactions must not wait for a rate-limit window.
	return { completed: outbox.completed, retryAfterMs: outbox.retryAfterMs };
}

let tokenProvider: (() => string | null) | null = null;

export function setTokenProvider(fn: () => string | null): void {
	// A token change (account switch/logout) cancels the pending retry and
	// aborts the in-flight fetch so stale ticks never touch the new account.
	inFlightController?.abort();
	inFlightController = null;
	clearRetryTimer();
	retryAttempt = 0;
	// Cursors and tombstones are account-scoped state.
	parkedCursor = null;
	failureCursor = null;
	failureCount = 0;
	activeSyncCursor = null;
	resetLocalTombstones();
	tokenProvider = fn;
}

function currentToken(): string | null {
	return tokenProvider?.() ?? null;
}

// Retry all terminally failed outbox operations (except deletes and chat
// management ops, which the runners already dropped instead of failing).
// Only call this on explicit online transition, not on every sync
// tick — otherwise terminal errors (validation, bad request) would
// loop forever. See useChatInteraction.ts → handleBackOnline.
export async function retryFailedOps(): Promise<void> {
	const ops = await outboxRepo.list();
	const failed = ops.filter(
		(o) =>
			o.status === "failed" &&
			o.kind !== "delete" &&
			o.kind !== "chatPin" &&
			o.kind !== "chatRename" &&
			o.kind !== "chatMemberAdd" &&
			o.kind !== "chatMemberRemove" &&
			o.kind !== "chatDelete" &&
			o.kind !== "threadCreate",
	);

	for (const op of failed) {
		op.status = undefined;
		op.attempts = 0;
		await outboxRepo.update(op);

		if (op.kind === "send" || op.kind === "edit") {
			const messageId = op.kind === "send" ? op.msgId : op.messageId;
			if (op.threadId === undefined) {
				await messagesRepo.markStatus(op.chatId, messageId, "queued");
			} else {
				await threadMessagesRepo.markStatus(op.threadId, messageId, "queued");
			}
		}
	}
}

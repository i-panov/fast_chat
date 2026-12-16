import { useEffect, useRef } from "react";
import { sseAuth } from "../api.ts";
import { webCrypto } from "../platform/crypto.ts";

type EventHandler = (event: string, data: unknown) => void | Promise<void>;

const RECONNECT_BASE_MS = 3000;
const RECONNECT_MAX_MS = 30_000;
const RECONNECT_JITTER_MS = 1000;

// The stream is authenticated by a separate request. A failure of that
// request leaves the stream open but unauthorized, and an unauthorized stream
// delivers no events without ever reporting an error — so the request is
// retried a few times before the stream is dropped and reopened.
const AUTH_RETRY_DELAYS_MS = [0, 200, 500, 1000, 2000];

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function isClosed(source: EventSource): boolean {
	try {
		return source.readyState === EventSource.CLOSED;
	} catch {
		return true;
	}
}

function isRateLimited(error: unknown): boolean {
	return (
		error instanceof Error &&
		"status" in error &&
		(error as { status?: number }).status === 429
	);
}

// Only the per-account stream cap is terminal: any other 429 (the sse-auth
// rate limit is 60/min per IP) clears on its own, and a reconnect with
// backoff succeeds later.
function isStreamLimit(error: unknown): boolean {
	return (
		error instanceof Error && (error as { code?: unknown }).code === "sse_limit"
	);
}

function isConnecting(source: EventSource): boolean {
	try {
		return source.readyState === EventSource.CONNECTING;
	} catch {
		return false;
	}
}

function reconnectDelayMs(attempt: number): number {
	const exp = Math.min(
		RECONNECT_MAX_MS,
		RECONNECT_BASE_MS * 2 ** Math.max(0, attempt - 1),
	);
	// Small random jitter avoids a thundering herd when the server
	// comes back after an outage.
	return exp + Math.random() * RECONNECT_JITTER_MS;
}

export function useSse(token: string, onEvent: EventHandler) {
	const onEventRef = useRef<EventHandler>(onEvent);

	useEffect(() => {
		onEventRef.current = onEvent;
	}, [onEvent]);

	useEffect(() => {
		if (token === "") {
			return;
		}

		// A fresh connectionId per effect run (i.e. per token): the
		// server binds the auth to the stream, so reusing the previous
		// account's id would authenticate the wrong stream after a switch.
		// Internal reconnects within one effect run keep the same id.
		const connectionId = webCrypto.randomUUID();
		const url = `/api/events?connectionId=${encodeURIComponent(connectionId)}`;
		let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
		let reconnectAttempt = 0;
		let closed = false;
		let currentSource: EventSource | null = null;
		let lastActivity = Date.now();
		let watchdogTimer: ReturnType<typeof setInterval> | null = null;

		// The server sends a real "ping" event every HeartbeatInterval
		// (30s). A half-open connection delivers nothing and raises no
		// error; without this watchdog the tab would sit silently forever.
		const WATCHDOG_TIMEOUT_MS = 90_000;
		function noteActivity() {
			lastActivity = Date.now();
		}

		function teardown() {
			closed = true;
			if (reconnectTimer !== null) {
				clearTimeout(reconnectTimer);
				reconnectTimer = null;
			}
			if (watchdogTimer !== null) {
				clearInterval(watchdogTimer);
				watchdogTimer = null;
			}
			currentSource?.close();
			currentSource = null;
		}

		function scheduleReconnect() {
			if (closed) return;
			if (reconnectTimer !== null) {
				clearTimeout(reconnectTimer);
			}
			reconnectAttempt += 1;
			reconnectTimer = setTimeout(() => {
				reconnectTimer = null;
				open();
			}, reconnectDelayMs(reconnectAttempt));
		}

		function open() {
			if (closed) return;

			currentSource?.close();
			const source = new EventSource(url);
			currentSource = source;
			noteActivity();

			source.addEventListener("ping", () => {
				if (source !== currentSource) return;
				noteActivity();
			});

			function addJSONListener(
				event: string,
				handler: (data: Record<string, unknown>) => void,
			) {
				source.addEventListener(event, (e: MessageEvent) => {
					try {
						handler(JSON.parse(e.data as string) as Record<string, unknown>);
						// A delivered data event proves the stream is both up
						// and authenticated: only now is the backoff earned.
						noteActivity();
						reconnectAttempt = 0;
					} catch {
						/* ignore */
					}
				});
			}

			const jsonEvents = [
				"new_message",
				"chat_created",
				"chat_updated",
				"chat_deleted",
				"chat_member_added",
				"chat_member_removed",
				"message_updated",
				"message_deleted",
				"message_delivered",
				"message_read",
				"message_reactions_updated",
				"chat_pinned",
				"user_status_changed",
				"thread_created",
				"thread_message_new",
				"thread_message_updated",
				"typing",
				"typing_stop",
				"bot_callback_answer",
				"call_incoming",
				"call_accepted",
				"call_ended",
				"call_ice",
				"group_call_started",
				"group_call_updated",
				"group_call_ended",
				"group_call_key",
				"token_expiring",
				"token_expired",
				"resync",
			];

			// Data events run strictly in arrival order: the handler is
			// async (IDB writes), and two events for one id (new_message
			// closely followed by message_deleted) must not interleave, or
			// the delete lands first and a ghost row survives.
			let eventChain: Promise<void> = Promise.resolve();
			for (const event of jsonEvents) {
				addJSONListener(event, (data) => {
					eventChain = eventChain
						.then(() => {
							// The stream is torn down on account switch: events
							// queued by the previous account must not run against
							// the new account's database.
							if (closed || source !== currentSource) return;
							return onEventRef.current(event, data);
						})
						.then(
							() => undefined,
							() => undefined,
						);
				});
			}

			source.addEventListener("connected", () => {
				// Ignore events from a superseded socket (e.g. one that was
				// closed by a manual reconnect while a queued event was still
				// being delivered).
				if (source !== currentSource) return;
				noteActivity();
				// The server sends "connected" before the authentication
				// request is answered, so the backoff is not reset here: a
				// stream that never authenticates would otherwise reconnect
				// every few seconds instead of backing off.
				void onEventRef.current("connected", null);
			});

			source.onopen = () => {
				if (source !== currentSource) return;
				noteActivity();
				void authenticate(source);
			};

			// authenticate makes the stream usable. A failed attempt is
			// retried a few times: the connection can be established before the
			// server has registered it, and a stream that stays open without
			// authorization delivers nothing and reports no error.
			async function authenticate(source: EventSource) {
				for (const delay of AUTH_RETRY_DELAYS_MS) {
					if (closed || source !== currentSource) return;

					if (delay > 0) {
						await sleep(delay);
					}

					if (closed || source !== currentSource) return;

					try {
						await sseAuth(connectionId, token);
						reconnectAttempt = 0;
						return;
					} catch (err) {
						if (err instanceof Error && err.message === "unauthorized") {
							// The session is gone: the app logs out through the
							// unauthorized event, retrying would not help.
							break;
						}
						if (isStreamLimit(err)) {
							// Per-account stream cap: reconnecting would only
							// hammer the same limit. Stop this tab until reload.
							teardown();
							void onEventRef.current("sse_limit", null);
							return;
						}
						if (isRateLimited(err)) {
							// The sse-auth rate limit (per IP) is transient:
							// stop retrying this stream and reconnect with the
							// exponential backoff instead of dying until reload.
							break;
						}
					}
				}

				if (closed || source !== currentSource) return;

				// Give up on this stream: close it and let the reconnect logic
				// open a new one. close() fires no error event, so the
				// reconnect is started here.
				source.close();
				void onEventRef.current("sse_closed", null);
				scheduleReconnect();
			}

			source.onerror = () => {
				if (source !== currentSource) return;
				if (isClosed(source)) {
					// CLOSED means the connection is finished — EventSource
					// won't retry on its own (that only happens in CONNECTING
					// state). Notify listeners (e.g. to schedule a sync) and
					// start a manual reconnect with exponential backoff.
					void onEventRef.current("sse_closed", null);
					scheduleReconnect();
					return;
				}
				// In CONNECTING state the browser handles retrying on its
				// own; only surface a transient error to listeners.
				if (isConnecting(source)) {
					return;
				}
				void onEventRef.current("error", null);
			};
		}

		watchdogTimer = setInterval(() => {
			if (closed || currentSource === null) return;
			if (Date.now() - lastActivity <= WATCHDOG_TIMEOUT_MS) return;
			// The stream is half-open: close it and reconnect from scratch.
			const source = currentSource;
			currentSource = null;
			source.close();
			void onEventRef.current("sse_closed", null);
			scheduleReconnect();
		}, 30_000);

		open();

		return () => {
			teardown();
		};
	}, [token]);
}

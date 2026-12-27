import { sseAuth } from "../api/index.ts";
import type { SseSocket } from "../ports/platform.ts";
import { getCrypto, getSse } from "../runtime.ts";
import {
	AUTH_RETRY_DELAYS_MS,
	reconnectDelayMs,
	WATCHDOG_TIMEOUT_MS,
} from "./ssePolicy.ts";

export type SseEventHandler = (
	event: string,
	data: unknown,
) => void | Promise<void>;

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimited(error: unknown): boolean {
	return (
		error instanceof Error &&
		"status" in error &&
		(error as { status?: number }).status === 429
	);
}

// Only the per-account stream cap is terminal: any other 429 (the sse-auth
// rate limit is 60/min per IP) clears on its own and reconnect succeeds later.
function isStreamLimit(error: unknown): boolean {
	return (
		error instanceof Error && (error as { code?: unknown }).code === "sse_limit"
	);
}

const JSON_EVENTS = [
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
] as const;

// SseTransportController owns the reconnect/auth/watchdog lifecycle of one
// account's event stream. The host supplies the socket via SseTransportPort:
// EventSource on web, a fetch stream or native module on mobile.
export class SseTransportController {
	private handler: SseEventHandler;
	private stopCurrent: (() => void) | null = null;

	constructor(handler: SseEventHandler) {
		this.handler = handler;
	}

	setOnEvent(handler: SseEventHandler): void {
		this.handler = handler;
	}

	start(token: string): void {
		if (token === "") return;
		this.stop();

		const connectionId = getCrypto().randomUUID();
		const url = `/api/events?connectionId=${encodeURIComponent(connectionId)}`;
		let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
		let reconnectAttempt = 0;
		let closed = false;
		let currentSource: SseSocket | null = null;
		let lastActivity = Date.now();
		let watchdogTimer: ReturnType<typeof setInterval> | null = null;

		const emit = (event: string, data: unknown): void => {
			void Promise.resolve(this.handler(event, data)).catch((err) => {
				console.warn("SSE handler failed", event, err);
			});
		};

		const noteActivity = (): void => {
			lastActivity = Date.now();
		};

		const teardown = (): void => {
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
			if (this.stopCurrent === teardown) this.stopCurrent = null;
		};
		this.stopCurrent = teardown;

		const scheduleReconnect = (): void => {
			if (closed) return;
			if (reconnectTimer !== null) {
				clearTimeout(reconnectTimer);
			}
			reconnectAttempt += 1;
			reconnectTimer = setTimeout(() => {
				reconnectTimer = null;
				open();
			}, reconnectDelayMs(reconnectAttempt));
		};

		const authenticate = async (source: SseSocket): Promise<void> => {
			for (const delay of AUTH_RETRY_DELAYS_MS) {
				if (closed || source !== currentSource) return;
				if (delay > 0) await sleep(delay);
				if (closed || source !== currentSource) return;
				try {
					await sseAuth(connectionId, token);
					reconnectAttempt = 0;
					return;
				} catch (err) {
					if (err instanceof Error && err.message === "unauthorized") {
						break;
					}
					if (isStreamLimit(err)) {
						teardown();
						emit("sse_limit", null);
						return;
					}
					if (isRateLimited(err)) {
						break;
					}
				}
			}
			if (closed || source !== currentSource) return;
			source.close();
			emit("sse_closed", null);
			scheduleReconnect();
		};

		const open = (): void => {
			if (closed) return;
			currentSource?.close();
			const source = getSse().connect(url);
			currentSource = source;
			noteActivity();

			source.addEventListener("ping", () => {
				if (source !== currentSource) return;
				noteActivity();
			});

			const addJSONListener = (
				event: string,
				handler: (data: Record<string, unknown>) => void,
			): void => {
				source.addEventListener(event, (raw) => {
					try {
						handler(JSON.parse(raw) as Record<string, unknown>);
						noteActivity();
						reconnectAttempt = 0;
					} catch (err) {
						console.warn("ignored malformed SSE payload", event, err);
					}
				});
			};

			let eventChain: Promise<void> = Promise.resolve();
			for (const event of JSON_EVENTS) {
				addJSONListener(event, (data) => {
					eventChain = eventChain
						.then(() => {
							if (closed || source !== currentSource) return;
							return this.handler(event, data);
						})
						.then(
							() => undefined,
							(err) => {
								console.warn("SSE handler failed", event, err);
							},
						);
				});
			}

			source.addEventListener("connected", () => {
				if (source !== currentSource) return;
				noteActivity();
				emit("connected", null);
			});

			source.onOpen(() => {
				if (source !== currentSource) return;
				noteActivity();
				void authenticate(source);
			});

			source.onError(() => {
				if (source !== currentSource) return;
				if (source.isClosed()) {
					emit("sse_closed", null);
					scheduleReconnect();
					return;
				}
				if (source.isConnecting()) return;
				emit("error", null);
			});
		};

		watchdogTimer = setInterval(() => {
			if (closed || currentSource === null) return;
			if (Date.now() - lastActivity <= WATCHDOG_TIMEOUT_MS) return;
			const source = currentSource;
			currentSource = null;
			source.close();
			emit("sse_closed", null);
			scheduleReconnect();
		}, 30_000);

		open();
	}

	stop(): void {
		const stop = this.stopCurrent;
		this.stopCurrent = null;
		stop?.();
	}
}

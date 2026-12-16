// Shared backoff/watchdog policy for the SSE transport and auth retry loop.
export const RECONNECT_BASE_MS = 3000;
export const RECONNECT_MAX_MS = 30_000;
export const RECONNECT_JITTER_MS = 1000;
export const WATCHDOG_TIMEOUT_MS = 90_000;
export const AUTH_RETRY_DELAYS_MS = [0, 200, 500, 1000, 2000] as const;

export function reconnectDelayMs(attempt: number): number {
	const exp = Math.min(
		RECONNECT_MAX_MS,
		RECONNECT_BASE_MS * 2 ** Math.max(0, attempt - 1),
	);
	return exp + Math.random() * RECONNECT_JITTER_MS;
}

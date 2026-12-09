// Error classification for the outbox queue: a server Retry-After is
// honoured exactly, but bounded so a malicious or odd value cannot park
// the queue forever. Extracted verbatim from ./outbox.ts (5A.5 split).
const RETRY_AFTER_REGEX = /retry-after:(.+)/;

const HTTP_STATUS_RE = /^http (\d{3})\b/;

// A server Retry-After is honoured exactly, but bounded so a malicious or
// odd value cannot park the queue forever. Value unchanged.
const RETRY_AFTER_MAX_MS = 5 * 60 * 1000;

// OutboxResult tells the caller whether the queue drained. A transient
// failure pauses it and carries the server's Retry-After. The caller owns the
// retry timer: sleeping inside the sync Web Lock would block every tab.
export interface OutboxResult {
	completed: boolean;
	retryAfterMs: number | null;
}

export function extractRetryAfterMs(err: unknown): number | null {
	if (!(err instanceof Error)) return null;
	const match = RETRY_AFTER_REGEX.exec(err.message);
	if (match === null) return null;

	const raw = match[1].trim();

	// Numeric form: seconds until retry.
	const seconds = Number(raw);
	if (Number.isFinite(seconds) && seconds > 0) {
		return Math.min(seconds * 1000, RETRY_AFTER_MAX_MS);
	}

	// HTTP-date form: absolute timestamp until retry.
	const date = new Date(raw);
	if (!Number.isNaN(date.getTime())) {
		const delta = date.getTime() - Date.now();
		if (delta > 0) {
			return Math.min(delta, RETRY_AFTER_MAX_MS);
		}
	}

	return null;
}

export function isUnauthorized(err: unknown): boolean {
	return err instanceof Error && err.message.toLowerCase() === "unauthorized";
}

export function isTransient(err: unknown): boolean {
	if (err instanceof Error) {
		const msg = err.message.toLowerCase();
		if (msg === "unauthorized") return false;
		const statusMatch = HTTP_STATUS_RE.exec(msg);
		if (statusMatch !== null) {
			const code = Number(statusMatch[1]);
			// 429 Too Many Requests is transient; other 4xx are terminal.
			// 5xx are transient too.
			return code >= 500 || code === 429;
		}
		// Network errors (fetch failed, DNS, etc.) are transient.
		return true;
	}
	return true;
}

export function isNotFound(err: unknown): boolean {
	if (err instanceof Error) {
		const msg = err.message.toLowerCase();
		// api.ts reports errors as "http <status>: ...", so match the 404
		// status instead of the whole string. Keep the legacy plain-text
		// match for older "message not found" errors.
		const statusMatch = HTTP_STATUS_RE.exec(msg);
		if (statusMatch !== null) return Number(statusMatch[1]) === 404;
		return msg.includes("message not found");
	}
	return false;
}

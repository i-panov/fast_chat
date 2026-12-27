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

// A transient failure is retried with backoff, but not forever: a permanent
// programming error or a deterministic 5xx would otherwise pin the head of the
// queue (and every chat behind it) as "sending" indefinitely.
export const MAX_TRANSIENT_ATTEMPTS = 6;
const TRANSIENT_5XX = new Set([500, 502, 503, 504]);
const NETWORK_ERROR_PATTERN =
	/network|fetch failed|failed to fetch|load failed|timed out|offline|internet/i;

function isNetworkLikeError(err: Error): boolean {
	if (err.name === "AbortError" || err.name === "TimeoutError") return true;
	return NETWORK_ERROR_PATTERN.test(err.message);
}

export function isTransient(err: unknown): boolean {
	if (err instanceof Error) {
		const msg = err.message.toLowerCase();
		if (msg === "unauthorized") return false;
		const statusMatch = HTTP_STATUS_RE.exec(msg);
		if (statusMatch !== null) {
			const code = Number(statusMatch[1]);
			// 429 and transient gateway/server errors retry; deterministic 4xx
			// and deterministic 5xx (501, 505, ...) are terminal.
			return code === 429 || TRANSIENT_5XX.has(code);
		}
		if (err instanceof TypeError) {
			// Browser/Node fetch failures are TypeErrors with a network message;
			// a programming TypeError ("Cannot read ...") is terminal.
			return isNetworkLikeError(err);
		}
		return isNetworkLikeError(err);
	}
	// Unknown throw shapes are retried within the bounded attempt budget
	// instead of hanging the queue forever.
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

// httpStatus reads the `http <status>` prefix the api client puts on every
// server refusal (see api/client.ts). Null means the error carries no
// status: a network failure the caller treats as transient.
export function httpStatus(err: unknown): number | null {
	if (!(err instanceof Error)) return null;
	const statusMatch = HTTP_STATUS_RE.exec(err.message.toLowerCase());
	return statusMatch === null ? null : Number(statusMatch[1]);
}

// ChatDisposition tells the chat-op runners what a server refusal means.
// Message paths are untouched: this classifier only serves the chat/thread
// kinds (chatPin/chatRename/chatMemberAdd/chatMemberRemove/chatDelete and
// threadCreate). A missing chat (404) drops the op as success — the drain
// runs before the pull in a tick, so the tombstone has simply not arrived
// yet (mirror runDelete). A refusal (400/403) is terminal: the op is
// dropped after reverting the optimistic row, never retried.
export type ChatDisposition = "success-drop" | "terminal-drop" | "rethrow";

export function classifyChatError(err: unknown): ChatDisposition {
	const status = httpStatus(err);
	if (status === 404) return "success-drop";
	if (status === 400 || status === 403) return "terminal-drop";
	return "rethrow";
}

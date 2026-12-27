// Refresh only shortly before expiry. The server token TTL defaults to 24h;
// a window wider than the TTL makes refreshDue always true and turns every
// mount/focus into a rotation (mobile loop, web call interruption).
const SESSION_REFRESH_WINDOW_MS = 60 * 60 * 1000;

// refreshDue reports whether expiresAt is close enough that opening the app
// should rotate the token. An expired or malformed value is left to the
// server: a 401 is the source of truth, and the client clock may be wrong.
export function refreshDue(
	expiresAt: string,
	now: number = Date.now(),
): boolean {
	const deadline = Date.parse(expiresAt);
	if (Number.isNaN(deadline)) return false;

	const remaining = deadline - now;
	return remaining > 0 && remaining <= SESSION_REFRESH_WINDOW_MS;
}

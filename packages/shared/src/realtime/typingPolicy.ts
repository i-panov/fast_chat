export const TYPING_TIMEOUT_MS = 3000;
export const TYPING_THROTTLE_MS = 2000;

// shouldSendTyping throttles "typing: true" events per chat while allowing
// "typing: false" through immediately.
export function shouldSendTyping(
	active: boolean,
	now: number,
	lastSentAt: number | undefined,
): boolean {
	return !active || now - (lastSentAt ?? 0) >= TYPING_THROTTLE_MS;
}

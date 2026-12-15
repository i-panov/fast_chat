function stripBase64Padding(value: string): string {
	// Linear instead of /=+$/: the regex is flagged for polynomial
	// backtracking on attacker-controlled base64 with many trailing '='.
	let end = value.length;
	while (end > 0 && value.charCodeAt(end - 1) === 61) end -= 1;
	return value.slice(0, end);
}

// Server-stored keys use padded standard base64, while libsodium emits
// URL-safe unpadded values. Accept both instead of relying on one variant.
export function decodeBase64(value: string): Uint8Array {
	const normalized = stripBase64Padding(
		value.replace(/-/g, "+").replace(/_/g, "/"),
	);
	const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
	const binary = atob(padded);
	return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

// samePublicKey compares key material by decoded bytes: the server stores
// padded StdEncoding while libsodium emits URL-safe unpadded text.
export function samePublicKey(left: string, right: string): boolean {
	try {
		const a = decodeBase64(left);
		const b = decodeBase64(right);
		return a.length === b.length && a.every((byte, index) => byte === b[index]);
	} catch {
		return left === right;
	}
}

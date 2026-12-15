const ALPHABET_STD =
	// biome-ignore lint/security/noSecrets: standard base64 alphabet
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const ALPHABET_URL =
	// biome-ignore lint/security/noSecrets: standard base64url alphabet
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function stripBase64Padding(value: string): string {
	// Linear instead of /=+$/: the regex is flagged for polynomial
	// backtracking on attacker-controlled base64 with many trailing '='.
	let end = value.length;
	while (end > 0 && value.charCodeAt(end - 1) === 61) end -= 1;
	return value.slice(0, end);
}

function encodeWith(bytes: Uint8Array, alphabet: string, pad: boolean): string {
	let out = "";
	for (let i = 0; i < bytes.length; i += 3) {
		const b0 = bytes[i] ?? 0;
		const b1 = bytes[i + 1];
		const b2 = bytes[i + 2];
		const triple = (b0 << 16) | ((b1 ?? 0) << 8) | (b2 ?? 0);
		out += alphabet[(triple >> 18) & 63];
		out += alphabet[(triple >> 12) & 63];
		if (b1 === undefined) {
			if (pad) out += "==";
			continue;
		}
		out += alphabet[(triple >> 6) & 63];
		if (b2 === undefined) {
			if (pad) out += "=";
			continue;
		}
		out += alphabet[triple & 63];
	}
	return out;
}

/** URL-safe unpadded base64, the format libsodium produces by default. */
export function encodeBase64Url(bytes: Uint8Array): string {
	return encodeWith(bytes, ALPHABET_URL, false);
}

/** Standard padded base64, used for arrays that predate URL-safe keys. */
export function encodeBase64(bytes: Uint8Array): string {
	return encodeWith(bytes, ALPHABET_STD, true);
}

// Server-stored keys use padded standard base64, while libsodium emits
// URL-safe unpadded values. Accept both instead of relying on one variant.
let decodeLookup: Int16Array | null = null;

function lookupTable(): Int16Array {
	if (decodeLookup === null) {
		const table = new Int16Array(128).fill(-1);
		for (let i = 0; i < ALPHABET_STD.length; i += 1) {
			table[ALPHABET_STD.charCodeAt(i)] = i;
		}
		decodeLookup = table;
	}
	return decodeLookup;
}

export function decodeBase64(value: string): Uint8Array {
	const normalized = stripBase64Padding(
		value.replace(/-/g, "+").replace(/_/g, "/"),
	);
	// A remainder of one base64 digit cannot encode a complete byte; old
	// atob rejected this length, and silently dropping it weakens validation
	// of server-supplied keys, signatures and backup blobs.
	if (normalized.length % 4 === 1) throw new Error("invalid base64");
	const lookup = lookupTable();
	const out = new Uint8Array(Math.floor((normalized.length * 3) / 4));
	let buffer = 0;
	let bits = 0;
	let index = 0;
	for (let i = 0; i < normalized.length; i += 1) {
		const code = normalized.charCodeAt(i);
		const value6 = code < 128 ? (lookup[code] ?? -1) : -1;
		if (value6 < 0) throw new Error("invalid base64");
		buffer = (buffer << 6) | value6;
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			out[index] = (buffer >> bits) & 0xff;
			index += 1;
		}
	}
	return out.slice(0, index);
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

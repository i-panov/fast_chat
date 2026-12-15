// Platform-neutral UTF-8 codec. Hermes and older runtimes do not guarantee
// TextEncoder/TextDecoder, and the E2EE wire format needs exact UTF-8 bytes.
// Encoding replaces unpaired surrogates with U+FFFD and decoding rejects
// malformed sequences, matching TextEncoder and a fatal UTF-8 TextDecoder.

const REPLACEMENT_CHARACTER = 0xfffd;
const MIN_TWO_BYTE = 0x80;
const MIN_THREE_BYTE = 0x800;
const MIN_FOUR_BYTE = 0x10000;
const MAX_CODE_POINT = 0x10ffff;
const INVALID_UTF8 = "invalid utf-8";

function pushCodePoint(out: number[], codePoint: number): void {
	if (codePoint < 0x80) {
		out.push(codePoint);
	} else if (codePoint < MIN_THREE_BYTE) {
		out.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
	} else if (codePoint < MIN_FOUR_BYTE) {
		out.push(
			0xe0 | (codePoint >> 12),
			0x80 | ((codePoint >> 6) & 0x3f),
			0x80 | (codePoint & 0x3f),
		);
	} else {
		out.push(
			0xf0 | (codePoint >> 18),
			0x80 | ((codePoint >> 12) & 0x3f),
			0x80 | ((codePoint >> 6) & 0x3f),
			0x80 | (codePoint & 0x3f),
		);
	}
}

export function utf8Encode(value: string): Uint8Array {
	const out: number[] = [];
	for (let i = 0; i < value.length; i += 1) {
		let code = value.charCodeAt(i);
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = i + 1 < value.length ? value.charCodeAt(i + 1) : -1;
			if (next >= 0xdc00 && next <= 0xdfff) {
				code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
				i += 1;
			} else {
				code = REPLACEMENT_CHARACTER;
			}
		} else if (code >= 0xdc00 && code <= 0xdfff) {
			code = REPLACEMENT_CHARACTER;
		}
		pushCodePoint(out, code);
	}
	return Uint8Array.from(out);
}

function decodeSequence(
	bytes: Uint8Array,
	start: number,
): { codePoint: number; next: number } {
	const first = bytes[start] ?? 0;
	let needed: number;
	let codePoint: number;
	let minimum: number;
	if (first >= 0xc2 && first <= 0xdf) {
		needed = 1;
		codePoint = first & 0x1f;
		minimum = MIN_TWO_BYTE;
	} else if (first >= 0xe0 && first <= 0xef) {
		needed = 2;
		codePoint = first & 0x0f;
		minimum = MIN_THREE_BYTE;
	} else if (first >= 0xf0 && first <= 0xf4) {
		needed = 3;
		codePoint = first & 0x07;
		minimum = MIN_FOUR_BYTE;
	} else {
		throw new Error(INVALID_UTF8);
	}
	if (start + needed >= bytes.length) {
		throw new Error(INVALID_UTF8);
	}
	for (let j = 1; j <= needed; j += 1) {
		const continuation = bytes[start + j] ?? 0;
		if ((continuation & 0xc0) !== 0x80) {
			throw new Error(INVALID_UTF8);
		}
		codePoint = (codePoint << 6) | (continuation & 0x3f);
	}
	if (
		codePoint < minimum ||
		codePoint > MAX_CODE_POINT ||
		(codePoint >= 0xd800 && codePoint <= 0xdfff)
	) {
		throw new Error(INVALID_UTF8);
	}
	return { codePoint, next: start + needed + 1 };
}

export function utf8Decode(bytes: Uint8Array): string {
	let out = "";
	for (let i = 0; i < bytes.length; ) {
		const first = bytes[i] ?? 0;
		if (first < 0x80) {
			out += String.fromCharCode(first);
			i += 1;
			continue;
		}
		const { codePoint, next } = decodeSequence(bytes, i);
		if (codePoint <= 0xffff) {
			out += String.fromCharCode(codePoint);
		} else {
			const offset = codePoint - MIN_FOUR_BYTE;
			out += String.fromCharCode(
				0xd800 + (offset >> 10),
				0xdc00 + (offset & 0x3ff),
			);
		}
		i = next;
	}
	return out;
}

import { getCrypto } from "../runtime.ts";
import type { FileKey } from "../types/api.ts";
import { decodeBase64, encodeBase64Url } from "../utils/base64.ts";
import { ensureSodium } from "./crypto.ts";

export type { FileKey } from "../types/api.ts";

const FILE_KEY_BYTES = 32;
const FILE_NONCE_BYTES = 24; // crypto_aead_xchacha20poly1305_ietf_NPUBBYTES

// hashBytes returns the SHA-256 hex digest of already-read bytes. It shares
// computePlaintextHash's digest so hashes stay comparable, but avoids
// re-reading the file when the caller already holds its content.
export async function hashBytes(data: Uint8Array): Promise<string> {
	await ensureSodium();
	const digest = await getCrypto().sha256(data);
	return Array.from(digest)
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

// encryptBytes encrypts already-read bytes with the file key. Prefer it over
// encryptFileStream when the plaintext was already read (e.g. for hashing)
// so large files are read from disk exactly once.
export async function encryptBytes(
	data: Uint8Array,
	fileKey: FileKey,
): Promise<Uint8Array> {
	await ensureSodium();
	const key = decodeBase64(fileKey.key);
	const nonce = decodeBase64(fileKey.nonce);
	return getCrypto().aeadEncrypt(data, null, nonce, key);
}

// generateFileKey creates a fresh random key for a file.
export async function generateFileKey(): Promise<FileKey> {
	await ensureSodium();
	const crypto = getCrypto();
	return {
		nonce: encodeBase64Url(crypto.randomBytes(FILE_NONCE_BYTES)),
		key: encodeBase64Url(crypto.randomBytes(FILE_KEY_BYTES)),
	};
}

// A minimal Blob-compatible binary source: browser Blob and a native
// { arrayBuffer() } wrapper both satisfy it.
export interface BinarySource {
	arrayBuffer(): Promise<ArrayBuffer>;
}

// encryptFileStream encrypts a binary source using XChaCha20-Poly1305 and
// returns the full ciphertext. Note: the entire file is loaded into memory —
// for very large files (multi-hundred MiB) this may cause memory pressure.
// Consider chunked streaming encryption if this becomes a bottleneck.
export async function encryptFileStream(
	blob: BinarySource,
	fileKey: FileKey,
): Promise<Uint8Array> {
	await ensureSodium();
	const key = decodeBase64(fileKey.key);
	const nonce = decodeBase64(fileKey.nonce);
	const data = new Uint8Array(await blob.arrayBuffer());
	return getCrypto().aeadEncrypt(data, null, nonce, key);
}

// decryptFileStream reverses encryptFileStream.
export async function decryptFileStream(
	ciphertext: Uint8Array,
	fileKey: FileKey,
): Promise<Uint8Array> {
	await ensureSodium();
	const key = decodeBase64(fileKey.key);
	const nonce = decodeBase64(fileKey.nonce);
	return getCrypto().aeadDecrypt(ciphertext, null, nonce, key);
}

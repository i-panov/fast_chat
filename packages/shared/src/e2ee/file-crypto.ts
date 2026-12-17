import { getCrypto } from "../runtime.ts";
import type { FileKey } from "../types/api.ts";
import { decodeBase64, encodeBase64Url } from "../utils/base64.ts";
import { ensureSodium } from "./crypto.ts";

export type { FileKey } from "../types/api.ts";

const FILE_KEY_BYTES = 32;
const FILE_NONCE_BYTES = 24; // crypto_aead_xchacha20poly1305_ietf_NPUBBYTES

// Chunked E2EE file format (FCFILE01), shared with the Python SDK:
//   MAGIC || [uint32 BE ciphertext_len][ciphertext]*
// Plaintext chunks are FILE_CHUNK_SIZE bytes; every chunk except the last is
// exactly that size and the last is shorter, including an empty terminal
// chunk when the plaintext is empty or a multiple of FILE_CHUNK_SIZE.
// The nonce for chunk i is the base nonce with big-endian uint64 i XORed into
// its last 8 bytes; AAD is MAGIC || uint64 BE i.
// Absence of MAGIC means the legacy whole-file AEAD format.
export const FILE_CHUNK_SIZE = 4 * 1024 * 1024;
export const FILE_MAGIC = Uint8Array.from([
	0x46, 0x43, 0x46, 0x49, 0x4c, 0x45, 0x30, 0x31,
]); // "FCFILE01"

const TAG_BYTES = 16;
const LENGTH_BYTES = 4;
const MAX_CHUNK_CIPHERTEXT = FILE_CHUNK_SIZE + TAG_BYTES;

function startsWithMagic(data: Uint8Array): boolean {
	if (data.length < FILE_MAGIC.length) return false;
	for (let i = 0; i < FILE_MAGIC.length; i++) {
		if (data[i] !== FILE_MAGIC[i]) return false;
	}
	return true;
}

function chunkNonce(baseNonce: Uint8Array, index: number): Uint8Array {
	const nonce = new Uint8Array(baseNonce);
	const hi = Math.floor(index / 0x1_0000_0000) >>> 0;
	const lo = index >>> 0;
	const at = nonce.length - 8;
	nonce[at] = (nonce[at] ?? 0) ^ ((hi >>> 24) & 0xff);
	nonce[at + 1] = (nonce[at + 1] ?? 0) ^ ((hi >>> 16) & 0xff);
	nonce[at + 2] = (nonce[at + 2] ?? 0) ^ ((hi >>> 8) & 0xff);
	nonce[at + 3] = (nonce[at + 3] ?? 0) ^ (hi & 0xff);
	nonce[at + 4] = (nonce[at + 4] ?? 0) ^ ((lo >>> 24) & 0xff);
	nonce[at + 5] = (nonce[at + 5] ?? 0) ^ ((lo >>> 16) & 0xff);
	nonce[at + 6] = (nonce[at + 6] ?? 0) ^ ((lo >>> 8) & 0xff);
	nonce[at + 7] = (nonce[at + 7] ?? 0) ^ (lo & 0xff);
	return nonce;
}

function chunkAAD(index: number): Uint8Array {
	const aad = new Uint8Array(FILE_MAGIC.length + 8);
	aad.set(FILE_MAGIC, 0);
	const view = new DataView(aad.buffer, aad.byteOffset + FILE_MAGIC.length, 8);
	view.setBigUint64(0, BigInt(index), false);
	return aad;
}

function asBlobPart(data: Uint8Array): BlobPart {
	const copy = new Uint8Array(data.length);
	copy.set(data);
	return copy;
}

function encodeRecord(ciphertext: Uint8Array): Uint8Array {
	const out = new Uint8Array(LENGTH_BYTES + ciphertext.length);
	const view = new DataView(out.buffer, out.byteOffset, LENGTH_BYTES);
	view.setUint32(0, ciphertext.length, false);
	out.set(ciphertext, LENGTH_BYTES);
	return out;
}

function encryptChunkedBytes(
	data: Uint8Array,
	key: Uint8Array,
	nonce: Uint8Array,
): Uint8Array {
	const crypto = getCrypto();
	const parts: Uint8Array[] = [FILE_MAGIC];
	let index = 0;
	for (let offset = 0; offset < data.length; offset += FILE_CHUNK_SIZE) {
		const chunk = data.subarray(
			offset,
			Math.min(offset + FILE_CHUNK_SIZE, data.length),
		);
		const ct = crypto.aeadEncrypt(
			chunk,
			chunkAAD(index),
			chunkNonce(nonce, index),
			key,
		);
		parts.push(encodeRecord(ct));
		index++;
	}
	if (data.length === 0 || data.length % FILE_CHUNK_SIZE === 0) {
		const ct = crypto.aeadEncrypt(
			new Uint8Array(0),
			chunkAAD(index),
			chunkNonce(nonce, index),
			key,
		);
		parts.push(encodeRecord(ct));
	}
	let total = 0;
	for (const part of parts) total += part.length;
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

function decryptChunkedBytes(
	ciphertext: Uint8Array,
	key: Uint8Array,
	nonce: Uint8Array,
): Uint8Array {
	const crypto = getCrypto();
	const parts: Uint8Array[] = [];
	let offset = FILE_MAGIC.length;
	let index = 0;
	let total = 0;
	while (true) {
		if (offset + LENGTH_BYTES > ciphertext.length) {
			throw new Error("truncated encrypted file");
		}
		const view = new DataView(
			ciphertext.buffer,
			ciphertext.byteOffset + offset,
			LENGTH_BYTES,
		);
		const len = view.getUint32(0, false);
		offset += LENGTH_BYTES;
		if (len < TAG_BYTES || len > MAX_CHUNK_CIPHERTEXT) {
			throw new Error("invalid encrypted chunk length");
		}
		if (offset + len > ciphertext.length) {
			throw new Error("truncated encrypted file chunk");
		}
		const chunk = ciphertext.subarray(offset, offset + len);
		offset += len;
		const plain = crypto.aeadDecrypt(
			chunk,
			chunkAAD(index),
			chunkNonce(nonce, index),
			key,
		);
		parts.push(plain);
		total += plain.length;
		if (plain.length < FILE_CHUNK_SIZE) {
			if (offset !== ciphertext.length) {
				throw new Error("trailing data after encrypted file");
			}
			break;
		}
		index++;
	}
	const out = new Uint8Array(total);
	let write = 0;
	for (const part of parts) {
		out.set(part, write);
		write += part.length;
	}
	return out;
}

// Incremental SHA-256 for streaming large files without loading them whole.
// libsodium-wrappers does not expose sha256_init/update/final, and WebCrypto
// hashes one buffer at a time.
const SHA256_K = Uint32Array.from([
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
	0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
	0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
	0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
	0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
	0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
	0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
	0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
	0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, shift: number): number {
	return ((value >>> shift) | (value << (32 - shift))) >>> 0;
}

class Sha256 {
	private readonly state = Uint32Array.from([
		0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
		0x1f83d9ab, 0x5be0cd19,
	]);
	private readonly buffer = new Uint8Array(64);
	private readonly w = new Uint32Array(64);
	private bufferLength = 0;
	private totalBytes = 0;

	update(data: Uint8Array): void {
		this.totalBytes += data.length;
		let offset = 0;
		if (this.bufferLength > 0) {
			const take = Math.min(64 - this.bufferLength, data.length);
			this.buffer.set(data.subarray(0, take), this.bufferLength);
			this.bufferLength += take;
			offset += take;
			if (this.bufferLength === 64) {
				this.compress(this.buffer, 0);
				this.bufferLength = 0;
			}
		}
		while (offset + 64 <= data.length) {
			this.compress(data, offset);
			offset += 64;
		}
		if (offset < data.length) {
			this.buffer.set(data.subarray(offset));
			this.bufferLength = data.length - offset;
		}
	}

	private compress(chunk: Uint8Array, offset: number): void {
		const w = this.w;
		for (let i = 0; i < 16; i++) {
			const j = offset + i * 4;
			w[i] =
				(((chunk[j] ?? 0) << 24) |
					((chunk[j + 1] ?? 0) << 16) |
					((chunk[j + 2] ?? 0) << 8) |
					(chunk[j + 3] ?? 0)) >>>
				0;
		}
		for (let i = 16; i < 64; i++) {
			const x = w[i - 15] ?? 0;
			const y = w[i - 2] ?? 0;
			const s0 = (rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3)) >>> 0;
			const s1 = (rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10)) >>> 0;
			w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
		}
		let a = this.state[0] ?? 0;
		let b = this.state[1] ?? 0;
		let c = this.state[2] ?? 0;
		let d = this.state[3] ?? 0;
		let e = this.state[4] ?? 0;
		let f = this.state[5] ?? 0;
		let g = this.state[6] ?? 0;
		let h = this.state[7] ?? 0;
		for (let i = 0; i < 64; i++) {
			const s1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
			const ch = ((e & f) ^ (~e & g)) >>> 0;
			const temp1 = (h + s1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
			const s0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
			const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
			const temp2 = (s0 + maj) >>> 0;
			h = g;
			g = f;
			f = e;
			e = (d + temp1) >>> 0;
			d = c;
			c = b;
			b = a;
			a = (temp1 + temp2) >>> 0;
		}
		this.state[0] = ((this.state[0] ?? 0) + a) >>> 0;
		this.state[1] = ((this.state[1] ?? 0) + b) >>> 0;
		this.state[2] = ((this.state[2] ?? 0) + c) >>> 0;
		this.state[3] = ((this.state[3] ?? 0) + d) >>> 0;
		this.state[4] = ((this.state[4] ?? 0) + e) >>> 0;
		this.state[5] = ((this.state[5] ?? 0) + f) >>> 0;
		this.state[6] = ((this.state[6] ?? 0) + g) >>> 0;
		this.state[7] = ((this.state[7] ?? 0) + h) >>> 0;
	}

	digestHex(): string {
		const finalLength = this.bufferLength < 56 ? 64 : 128;
		const block = new Uint8Array(finalLength);
		block.set(this.buffer.subarray(0, this.bufferLength), 0);
		block[this.bufferLength] = 0x80;
		const view = new DataView(block.buffer);
		// SHA-256 pads with the message length in bits as a big-endian uint64.
		// BigInt keeps files over 512 MiB (and the 32-bit counter wrap) exact.
		view.setBigUint64(finalLength - 8, BigInt(this.totalBytes) * 8n, false);
		this.compress(block, 0);
		if (finalLength === 128) this.compress(block, 64);
		return Array.from(this.state, (word) =>
			word.toString(16).padStart(8, "0"),
		).join("");
	}
}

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

// hashBlob computes the SHA-256 hex digest of a Blob chunk by chunk, without
// loading the whole file into memory. Hosts with a worker-backed crypto port
// offload the hashing; otherwise hashBlobLocal runs it on the caller thread.
export async function hashBlob(blob: Blob): Promise<string> {
	await ensureSodium();
	const crypto = getCrypto();
	if (crypto.hashBlob !== undefined) return crypto.hashBlob(blob);
	return hashBlobLocal(blob);
}

export async function hashBlobLocal(blob: Blob): Promise<string> {
	await ensureSodium();
	const hasher = new Sha256();
	for (let offset = 0; offset < blob.size; offset += FILE_CHUNK_SIZE) {
		const chunk = new Uint8Array(
			await blob
				.slice(offset, Math.min(offset + FILE_CHUNK_SIZE, blob.size))
				.arrayBuffer(),
		);
		hasher.update(chunk);
	}
	return hasher.digestHex();
}

// encryptBytes encrypts already-read bytes with the file key in the chunked
// format. Prefer hashAndEncryptFileBlob for files on disk.
export async function encryptBytes(
	data: Uint8Array,
	fileKey: FileKey,
): Promise<Uint8Array> {
	await ensureSodium();
	const key = decodeBase64(fileKey.key);
	const nonce = decodeBase64(fileKey.nonce);
	return encryptChunkedBytes(data, key, nonce);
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

// hashAndEncryptFileBlob hashes the plaintext and encrypts it chunk by chunk
// in one streaming pass. Only one chunk is held in memory at a time; each
// chunk is wrapped in its own Blob right away so the JS heap does not retain
// raw ciphertext typed arrays for the whole file.
export async function hashAndEncryptFileBlob(
	blob: Blob,
	fileKey: FileKey,
): Promise<{ plaintextHash: string; ciphertext: Blob }> {
	await ensureSodium();
	const crypto = getCrypto();
	if (crypto.hashAndEncryptFileBlob !== undefined) {
		return crypto.hashAndEncryptFileBlob(blob, fileKey);
	}
	return hashAndEncryptFileBlobLocal(blob, fileKey);
}

async function encryptFileBlobChunks(
	blob: Blob,
	fileKey: FileKey,
	hasher?: Sha256,
): Promise<Blob> {
	await ensureSodium();
	const key = decodeBase64(fileKey.key);
	const nonce = decodeBase64(fileKey.nonce);
	const crypto = getCrypto();
	const parts: Blob[] = [new Blob([FILE_MAGIC.slice()])];
	let index = 0;
	for (let offset = 0; offset < blob.size; offset += FILE_CHUNK_SIZE) {
		const chunk = new Uint8Array(
			await blob
				.slice(offset, Math.min(offset + FILE_CHUNK_SIZE, blob.size))
				.arrayBuffer(),
		);
		hasher?.update(chunk);
		const ciphertext = crypto.aeadEncrypt(
			chunk,
			chunkAAD(index),
			chunkNonce(nonce, index),
			key,
		);
		parts.push(new Blob([asBlobPart(encodeRecord(ciphertext))]));
		index++;
	}
	if (blob.size === 0 || blob.size % FILE_CHUNK_SIZE === 0) {
		const ciphertext = crypto.aeadEncrypt(
			new Uint8Array(0),
			chunkAAD(index),
			chunkNonce(nonce, index),
			key,
		);
		parts.push(new Blob([asBlobPart(encodeRecord(ciphertext))]));
	}
	return new Blob(parts);
}

export async function hashAndEncryptFileBlobLocal(
	blob: Blob,
	fileKey: FileKey,
): Promise<{ plaintextHash: string; ciphertext: Blob }> {
	await ensureSodium();
	const hasher = new Sha256();
	const ciphertext = await encryptFileBlobChunks(blob, fileKey, hasher);
	return { plaintextHash: hasher.digestHex(), ciphertext };
}

// encryptFileBlob encrypts a Blob into the chunked FCFILE01 format without
// hashing it. Callers that already have the plaintext hash (e.g. duplicate
// detection before choosing a fresh key) use this to avoid hashing twice.
export async function encryptFileBlob(
	blob: Blob,
	fileKey: FileKey,
): Promise<Blob> {
	await ensureSodium();
	const crypto = getCrypto();
	if (crypto.encryptFileBlob !== undefined) {
		return crypto.encryptFileBlob(blob, fileKey);
	}
	return encryptFileBlobLocal(blob, fileKey);
}

export function encryptFileBlobLocal(
	blob: Blob,
	fileKey: FileKey,
): Promise<Blob> {
	return encryptFileBlobChunks(blob, fileKey);
}

// encryptFileStream encrypts a binary source using the chunked format and
// returns the full ciphertext. Kept for small in-memory callers and tests.
export async function encryptFileStream(
	blob: BinarySource,
	fileKey: FileKey,
): Promise<Uint8Array> {
	await ensureSodium();
	const key = decodeBase64(fileKey.key);
	const nonce = decodeBase64(fileKey.nonce);
	const data = new Uint8Array(await blob.arrayBuffer());
	return encryptChunkedBytes(data, key, nonce);
}

// decryptFileStream reverses encryptFileStream. It also reads the legacy
// whole-file AEAD format when the ciphertext has no FCFILE01 magic.
export async function decryptFileStream(
	ciphertext: Uint8Array,
	fileKey: FileKey,
): Promise<Uint8Array> {
	await ensureSodium();
	const key = decodeBase64(fileKey.key);
	const nonce = decodeBase64(fileKey.nonce);
	if (startsWithMagic(ciphertext)) {
		return decryptChunkedBytes(ciphertext, key, nonce);
	}
	return getCrypto().aeadDecrypt(ciphertext, null, nonce, key);
}

// decryptFileBlob decrypts a ciphertext Blob chunk by chunk, returning a Blob
// backed by plaintext chunk Blobs. Legacy whole-file ciphertext is still
// accepted.
export async function decryptFileBlob(
	blob: Blob,
	fileKey: FileKey,
	mimeType?: string,
): Promise<Blob> {
	await ensureSodium();
	const crypto = getCrypto();
	if (crypto.decryptFileBlob !== undefined) {
		return crypto.decryptFileBlob(blob, fileKey, mimeType);
	}
	return decryptFileBlobLocal(blob, fileKey, mimeType);
}

// Streaming helpers for hosts that decrypt a file chunk-by-chunk on disk
// instead of buffering the whole ciphertext in memory.
export const FILE_TAG_BYTES = 16;
export const FILE_LENGTH_BYTES = 4;
export const FILE_MAX_CHUNK_CIPHERTEXT = FILE_CHUNK_SIZE + TAG_BYTES;
export function fileChunkNonce(
	baseNonce: Uint8Array,
	index: number,
): Uint8Array {
	return chunkNonce(baseNonce, index);
}
export function fileChunkAAD(index: number): Uint8Array {
	return chunkAAD(index);
}

export async function decryptFileBlobLocal(
	blob: Blob,
	fileKey: FileKey,
	mimeType?: string,
): Promise<Blob> {
	await ensureSodium();
	const key = decodeBase64(fileKey.key);
	const nonce = decodeBase64(fileKey.nonce);
	const type = mimeType ?? "";
	const magic = new Uint8Array(
		await blob.slice(0, FILE_MAGIC.length).arrayBuffer(),
	);
	if (!startsWithMagic(magic)) {
		const ciphertext = new Uint8Array(await blob.arrayBuffer());
		const plain = getCrypto().aeadDecrypt(ciphertext, null, nonce, key);
		return new Blob([asBlobPart(plain)], { type });
	}
	const parts: Blob[] = [];
	let offset = FILE_MAGIC.length;
	let index = 0;
	while (true) {
		if (offset + LENGTH_BYTES > blob.size) {
			throw new Error("truncated encrypted file");
		}
		const head = new Uint8Array(
			await blob.slice(offset, offset + LENGTH_BYTES).arrayBuffer(),
		);
		const len = new DataView(
			head.buffer,
			head.byteOffset,
			LENGTH_BYTES,
		).getUint32(0, false);
		offset += LENGTH_BYTES;
		if (len < TAG_BYTES || len > MAX_CHUNK_CIPHERTEXT) {
			throw new Error("invalid encrypted chunk length");
		}
		if (offset + len > blob.size) {
			throw new Error("truncated encrypted file chunk");
		}
		const ciphertext = new Uint8Array(
			await blob.slice(offset, offset + len).arrayBuffer(),
		);
		offset += len;
		const plain = getCrypto().aeadDecrypt(
			ciphertext,
			chunkAAD(index),
			chunkNonce(nonce, index),
			key,
		);
		parts.push(new Blob([asBlobPart(plain)]));
		if (plain.length < FILE_CHUNK_SIZE) {
			if (offset !== blob.size) {
				throw new Error("trailing data after encrypted file");
			}
			break;
		}
		index++;
	}
	return new Blob(parts, { type });
}

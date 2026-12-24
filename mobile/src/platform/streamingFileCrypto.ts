import {
	FILE_CHUNK_SIZE,
	FILE_LENGTH_BYTES,
	FILE_MAGIC,
	FILE_MAX_CHUNK_CIPHERTEXT,
	FILE_TAG_BYTES,
	fileChunkAAD,
	fileChunkNonce,
} from "@fastchat/shared/e2ee/file-crypto";
import { getCrypto } from "@fastchat/shared/runtime";
import type { FileKey } from "@fastchat/shared/types/api";
import { decodeBase64 } from "@fastchat/shared/utils/base64";
import { File as ExpoFile, FileMode } from "expo-file-system";

async function readExact(
	handle: ReturnType<ExpoFile["open"]>,
	length: number,
): Promise<Uint8Array> {
	const out = new Uint8Array(length);
	let read = 0;
	while (read < length) {
		const chunk = await handle.readBytes(length - read);
		if (chunk.length === 0) {
			throw new Error("truncated encrypted file");
		}
		out.set(chunk, read);
		read += chunk.length;
	}
	return out;
}

// Decrypts a ciphertext file on disk into plaintext file on disk using the
// FCFILE01 chunk format, holding at most one 4 MiB chunk in memory. Falls
// back to legacy whole-file AEAD (no magic) by reading the remainder whole.
export async function decryptFileToFile(
	sourceUri: string,
	target: ExpoFile,
	fileKey: FileKey,
	onProgress?: (ratio: number) => void,
): Promise<void> {
	const key = decodeBase64(fileKey.key);
	const nonce = decodeBase64(fileKey.nonce);
	const source = new ExpoFile(sourceUri);
	const total = source.size;
	if (total === null) throw new Error("encrypted file is unreadable");
	const report = (consumed: number) => {
		if (total > 0) onProgress?.(Math.min(1, Math.max(0, consumed / total)));
	};
	const input = source.open(FileMode.ReadOnly);
	const output = target.open(FileMode.WriteOnly);
	try {
		const magic = await readExact(input, FILE_MAGIC.length);
		const hasMagic = magic.every((byte, i) => byte === FILE_MAGIC[i]);
		const crypto = getCrypto();
		if (!hasMagic) {
			const restLen = total - FILE_MAGIC.length;
			const head = magic;
			const rest =
				restLen > 0 ? await readExact(input, restLen) : new Uint8Array(0);
			const ciphertext = new Uint8Array(head.length + rest.length);
			ciphertext.set(head, 0);
			ciphertext.set(rest, head.length);
			const plain = crypto.aeadDecrypt(ciphertext, null, nonce, key);
			await output.writeBytes(plain);
			report(total);
			return;
		}
		let index = 0;
		let consumed = FILE_MAGIC.length;
		while (true) {
			if (consumed + FILE_LENGTH_BYTES > total) {
				throw new Error("truncated encrypted file");
			}
			const lengthBytes = await readExact(input, FILE_LENGTH_BYTES);
			consumed += FILE_LENGTH_BYTES;
			const len = new DataView(
				lengthBytes.buffer,
				lengthBytes.byteOffset,
				FILE_LENGTH_BYTES,
			).getUint32(0, false);
			if (len < FILE_TAG_BYTES || len > FILE_MAX_CHUNK_CIPHERTEXT) {
				throw new Error("invalid encrypted chunk length");
			}
			if (consumed + len > total) {
				throw new Error("truncated encrypted file chunk");
			}
			const ciphertext = await readExact(input, len);
			consumed += len;
			const plain = crypto.aeadDecrypt(
				ciphertext,
				fileChunkAAD(index),
				fileChunkNonce(nonce, index),
				key,
			);
			await output.writeBytes(plain);
			report(consumed);
			if (plain.length < FILE_CHUNK_SIZE) {
				if (consumed !== total) {
					throw new Error("trailing data after encrypted file");
				}
				break;
			}
			index += 1;
		}
	} finally {
		try {
			input.close();
		} catch {
			// already closed
		}
		try {
			output.close();
		} catch {
			// already closed
		}
	}
}

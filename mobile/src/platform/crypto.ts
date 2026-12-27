import {
	FILE_CHUNK_SIZE,
	FILE_LENGTH_BYTES,
	FILE_MAGIC,
	FILE_MAX_CHUNK_CIPHERTEXT,
	FILE_TAG_BYTES,
	fileChunkAAD,
	fileChunkNonce,
} from "@fastchat/shared/e2ee/file-crypto";
import type { CryptoPort } from "@fastchat/shared/ports/crypto";
import type { FileKey } from "@fastchat/shared/types/api";
import { decodeBase64 } from "@fastchat/shared/utils/base64";
import { utf8Decode } from "@fastchat/shared/utils/utf8";
import { randomUUID } from "expo-crypto";
import { File as ExpoFile, FileMode, Paths } from "expo-file-system";
import sodium from "react-native-libsodium";
import * as QuickCrypto from "react-native-quick-crypto";
import { fileUriOf, MobileFileBlob } from "./mobileFile.ts";

function ownBytes(data: Uint8Array): Uint8Array {
	return new Uint8Array(data);
}

// react-native-libsodium's JSI binding accepts AAD only as a UTF-8 string;
// shared passes bytes (or null when there is no AAD), so normalize here.
function aadString(data: Uint8Array | null | undefined): string {
	if (data === null || data === undefined || data.length === 0) return "";
	return utf8Decode(data);
}

function privateKeyOf(pair: {
	privateKey?: Uint8Array;
	secretKey?: Uint8Array;
}): Uint8Array {
	const key = pair.privateKey ?? pair.secretKey;
	if (key === undefined)
		throw new Error("libsodium keypair has no private key");
	return ownBytes(key);
}

// Native crypto adapter: react-native-libsodium JSI bindings provide all
// libsodium primitives, react-native-quick-crypto provides SHA-256/PBKDF2, and
// expo-crypto supplies UUIDv4. Optional blob-file offload is intentionally not
// implemented yet: shared falls back to the unchanged streaming path.

function hex(bytes: Uint8Array): string {
	return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function writeRecord(ciphertext: Uint8Array): Uint8Array {
	const out = new Uint8Array(FILE_LENGTH_BYTES + ciphertext.length);
	new DataView(out.buffer, out.byteOffset, FILE_LENGTH_BYTES).setUint32(
		0,
		ciphertext.length,
		false,
	);
	out.set(ciphertext, FILE_LENGTH_BYTES);
	return out;
}

async function encryptBlobToFile(
	blob: Blob,
	fileKey: FileKey,
	withHash: boolean,
): Promise<{ plaintextHash: string | null; ciphertext: Blob }> {
	const key = decodeBase64(fileKey.key);
	const nonce = decodeBase64(fileKey.nonce);
	const hash = withHash ? QuickCrypto.createHash("sha256") : null;
	const outFile = new ExpoFile(Paths.cache, `fastchat-enc-${randomUUID()}.bin`);
	if (outFile.exists) outFile.delete();
	outFile.create({ overwrite: true });
	const out = outFile.open(FileMode.WriteOnly);
	let index = 0;
	const total = blob.size;
	try {
		await out.writeBytes(FILE_MAGIC);
		const emit = async (plain: Uint8Array): Promise<void> => {
			hash?.update(plain);
			const ct = ownBytes(
				sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
					plain,
					aadString(fileChunkAAD(index)),
					null,
					fileChunkNonce(nonce, index),
					key,
				),
			);
			await out.writeBytes(writeRecord(ct));
			index += 1;
		};
		const uri = fileUriOf(blob);
		if (uri !== null) {
			const source = new ExpoFile(uri);
			const input = source.open(FileMode.ReadOnly);
			try {
				let remaining = total;
				while (remaining > 0) {
					const chunk = await input.readBytes(
						Math.min(FILE_CHUNK_SIZE, remaining),
					);
					if (chunk.length === 0) break;
					remaining -= chunk.length;
					await emit(chunk);
				}
			} finally {
				input.close();
			}
		} else {
			const bytes = new Uint8Array(await blob.arrayBuffer());
			for (let offset = 0; offset < total; offset += FILE_CHUNK_SIZE) {
				await emit(
					bytes.subarray(offset, Math.min(offset + FILE_CHUNK_SIZE, total)),
				);
			}
		}
		if (total === 0 || total % FILE_CHUNK_SIZE === 0) {
			await emit(new Uint8Array(0));
		}
	} finally {
		out.close();
	}
	return {
		plaintextHash: hash === null ? null : hex(hash.digest()),
		ciphertext: new MobileFileBlob(
			outFile,
			"encrypted",
			"application/octet-stream",
		) as unknown as Blob,
	};
}

async function readExact(
	handle: ReturnType<ExpoFile["open"]>,
	length: number,
): Promise<Uint8Array> {
	const out = new Uint8Array(length);
	let read = 0;
	while (read < length) {
		const chunk = await handle.readBytes(length - read);
		if (chunk.length === 0) throw new Error("truncated encrypted file");
		out.set(chunk, read);
		read += chunk.length;
	}
	return out;
}

async function decryptBlobFromFile(
	blob: Blob,
	fileKey: FileKey,
	mimeType: string,
): Promise<Blob> {
	const key = decodeBase64(fileKey.key);
	const nonce = decodeBase64(fileKey.nonce);
	const sourceUri = fileUriOf(blob);
	const outFile = new ExpoFile(Paths.cache, `fastchat-dec-${randomUUID()}.bin`);
	if (outFile.exists) outFile.delete();
	outFile.create({ overwrite: true });
	const output = outFile.open(FileMode.WriteOnly);
	const decrypt = (ct: Uint8Array, index: number | null): Uint8Array =>
		ownBytes(
			index === null
				? sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
						null,
						ct,
						"",
						nonce,
						key,
					)
				: sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
						null,
						ct,
						aadString(fileChunkAAD(index)),
						fileChunkNonce(nonce, index),
						key,
					),
		);
	try {
		if (sourceUri === null) {
			const bytes = new Uint8Array(await blob.arrayBuffer());
			const magicLen = FILE_MAGIC.length;
			const hasMagic =
				bytes.length >= magicLen &&
				bytes.subarray(0, magicLen).every((b, i) => b === FILE_MAGIC[i]);
			if (!hasMagic) {
				await output.writeBytes(decrypt(bytes, null));
			} else {
				let offset = magicLen;
				let index = 0;
				while (offset + FILE_LENGTH_BYTES <= bytes.length) {
					const len = new DataView(
						bytes.buffer,
						bytes.byteOffset + offset,
						FILE_LENGTH_BYTES,
					).getUint32(0, false);
					offset += FILE_LENGTH_BYTES;
					const plain = decrypt(bytes.subarray(offset, offset + len), index);
					offset += len;
					await output.writeBytes(plain);
					if (plain.length < FILE_CHUNK_SIZE) break;
					index += 1;
				}
			}
			return new MobileFileBlob(
				outFile,
				"decrypted",
				mimeType,
			) as unknown as Blob;
		}
		const source = new ExpoFile(sourceUri);
		const total = source.size ?? 0;
		const input = source.open(FileMode.ReadOnly);
		try {
			const magic = await readExact(input, FILE_MAGIC.length);
			const hasMagic = magic.every((b, i) => b === FILE_MAGIC[i]);
			if (!hasMagic) {
				const restLen = total - FILE_MAGIC.length;
				const rest =
					restLen > 0 ? await readExact(input, restLen) : new Uint8Array(0);
				const ct = new Uint8Array(FILE_MAGIC.length + rest.length);
				ct.set(magic, 0);
				ct.set(rest, FILE_MAGIC.length);
				await output.writeBytes(decrypt(ct, null));
			} else {
				let consumed = FILE_MAGIC.length;
				let index = 0;
				while (true) {
					if (consumed + FILE_LENGTH_BYTES > total)
						throw new Error("truncated encrypted file");
					const lenBytes = await readExact(input, FILE_LENGTH_BYTES);
					consumed += FILE_LENGTH_BYTES;
					const len = new DataView(
						lenBytes.buffer,
						lenBytes.byteOffset,
						FILE_LENGTH_BYTES,
					).getUint32(0, false);
					if (len < FILE_TAG_BYTES || len > FILE_MAX_CHUNK_CIPHERTEXT)
						throw new Error("invalid encrypted chunk length");
					if (consumed + len > total)
						throw new Error("truncated encrypted file chunk");
					const ct = await readExact(input, len);
					consumed += len;
					const plain = decrypt(ct, index);
					await output.writeBytes(plain);
					if (plain.length < FILE_CHUNK_SIZE) break;
					index += 1;
				}
			}
		} finally {
			input.close();
		}
	} finally {
		output.close();
	}
	return new MobileFileBlob(outFile, "decrypted", mimeType) as unknown as Blob;
}

export const mobileCrypto: CryptoPort = {
	async init() {
		// JSI libsodium is ready synchronously once the native module loads.
	},
	randomUUID() {
		return randomUUID();
	},
	signKeypair() {
		const pair = sodium.crypto_sign_keypair();
		return {
			publicKey: ownBytes(pair.publicKey),
			privateKey: privateKeyOf(pair),
		};
	},
	signKeypairFromSeed(seed) {
		const pair = sodium.crypto_sign_seed_keypair(seed);
		return {
			publicKey: ownBytes(pair.publicKey),
			privateKey: privateKeyOf(pair),
		};
	},
	boxKeypair() {
		const pair = sodium.crypto_box_keypair();
		return {
			publicKey: ownBytes(pair.publicKey),
			privateKey: privateKeyOf(pair),
		};
	},
	signDetached(message, privateKey) {
		return ownBytes(sodium.crypto_sign_detached(message, privateKey));
	},
	verifySignDetached(signature, message, publicKey) {
		return sodium.crypto_sign_verify_detached(signature, message, publicKey);
	},
	boxEasy(plaintext, nonce, recipientPublicKey, senderPrivateKey) {
		return ownBytes(
			sodium.crypto_box_easy(
				plaintext,
				nonce,
				recipientPublicKey,
				senderPrivateKey,
			),
		);
	},
	boxOpenEasy(ciphertext, nonce, senderPublicKey, recipientPrivateKey) {
		return ownBytes(
			sodium.crypto_box_open_easy(
				ciphertext,
				nonce,
				senderPublicKey,
				recipientPrivateKey,
			),
		);
	},
	boxSeal(plaintext, recipientPublicKey) {
		return ownBytes(sodium.crypto_box_seal(plaintext, recipientPublicKey));
	},
	boxSealOpen(ciphertext, recipientPublicKey, recipientPrivateKey) {
		return ownBytes(
			sodium.crypto_box_seal_open(
				ciphertext,
				recipientPublicKey,
				recipientPrivateKey,
			),
		);
	},
	aeadEncrypt(plaintext, additionalData, nonce, key) {
		return ownBytes(
			sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
				plaintext,
				aadString(additionalData),
				null,
				nonce,
				key,
			),
		);
	},
	aeadDecrypt(ciphertext, additionalData, nonce, key) {
		return ownBytes(
			sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
				null,
				ciphertext,
				aadString(additionalData),
				nonce,
				key,
			),
		);
	},
	generichash(outLen, data, key) {
		return ownBytes(sodium.crypto_generichash(outLen, data, key ?? null));
	},
	randomBytes(length) {
		return ownBytes(sodium.randombytes_buf(length));
	},
	async sha256(data) {
		const hash = QuickCrypto.createHash("sha256");
		hash.update(data);
		return ownBytes(hash.digest());
	},
	async hashBlob(blob) {
		const uri = fileUriOf(blob);
		const hash = QuickCrypto.createHash("sha256");
		if (uri === null) {
			hash.update(new Uint8Array(await blob.arrayBuffer()));
			return hex(hash.digest());
		}
		const file = new ExpoFile(uri);
		const size = file.size ?? 0;
		const handle = file.open(FileMode.ReadOnly);
		try {
			let remaining = size;
			while (remaining > 0) {
				const chunk = await handle.readBytes(
					Math.min(FILE_CHUNK_SIZE, remaining),
				);
				if (chunk.length === 0) break;
				hash.update(chunk);
				remaining -= chunk.length;
			}
		} finally {
			handle.close();
		}
		return hex(hash.digest());
	},
	async hashAndEncryptFileBlob(blob, fileKey) {
		const { plaintextHash, ciphertext } = await encryptBlobToFile(
			blob,
			fileKey,
			true,
		);
		return { plaintextHash: plaintextHash ?? "", ciphertext };
	},
	async encryptFileBlob(blob, fileKey) {
		const { ciphertext } = await encryptBlobToFile(blob, fileKey, false);
		return ciphertext;
	},
	async decryptFileBlob(blob, fileKey, mimeType) {
		return decryptBlobFromFile(
			blob,
			fileKey,
			mimeType ?? "application/octet-stream",
		);
	},
	async pbkdf2Sha256(password, salt, iterations, keyBytes) {
		return new Promise<Uint8Array>((resolve, reject) => {
			try {
				QuickCrypto.pbkdf2(
					password,
					salt,
					iterations,
					keyBytes,
					"sha256",
					(error, derivedKey) => {
						if (error !== null && error !== undefined) {
							reject(error instanceof Error ? error : new Error(String(error)));
							return;
						}
						resolve(ownBytes(derivedKey ?? new Uint8Array(keyBytes)));
					},
				);
			} catch (error) {
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		});
	},
};

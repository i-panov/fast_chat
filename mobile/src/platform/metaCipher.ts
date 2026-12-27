import { decodeBase64, encodeBase64Url } from "@fastchat/shared/utils/base64";
import { utf8Decode, utf8Encode } from "@fastchat/shared/utils/utf8";
import { getRandomBytesAsync } from "expo-crypto";
import sodium from "react-native-libsodium";
import type { SecureValueStore } from "./authStorage.ts";

const META_KEY_NAME = "fastchat.sqliteMetaKey";
const META_PREFIX = "enc:v1:";
const KEY_BYTES = 32;
const NONCE_BYTES = 24;
const BINARY_PREFIX = new Uint8Array([0x46, 0x43, 0x45, 0x4e, 0x43, 0x31]);

export interface MetaCipher {
	protect(raw: string): Promise<string>;
	unprotect(stored: string): Promise<string>;
	protectBytes(raw: Uint8Array): Promise<Uint8Array>;
	unprotectBytes(stored: Uint8Array): Promise<Uint8Array>;
}

// createMetaCipher encrypts every SQLite meta value at rest with
// XChaCha20-Poly1305. The 32-byte key lives in SecureStore (Android Keystore /
// iOS Keychain), never in the database or an OS backup. Legacy plaintext rows
// are returned as-is and are rewritten encrypted on the next set().
export function createMetaCipher(store: SecureValueStore): MetaCipher {
	let keyPromise: Promise<Uint8Array> | null = null;

	async function loadKey(): Promise<Uint8Array> {
		const stored = await store.getItem(META_KEY_NAME);
		if (stored !== null && stored !== "") {
			const raw = decodeBase64(stored);
			if (raw.length === KEY_BYTES) return raw;
		}
		const key = await getRandomBytesAsync(KEY_BYTES);
		await store.setItem(META_KEY_NAME, encodeBase64Url(key));
		return key;
	}

	function key(): Promise<Uint8Array> {
		keyPromise ??= loadKey();
		return keyPromise;
	}

	return {
		async protect(raw) {
			const nonce = await getRandomBytesAsync(NONCE_BYTES);
			const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
				utf8Encode(raw),
				"meta-v1",
				null,
				nonce,
				await key(),
			);
			const combined = new Uint8Array(nonce.length + ciphertext.length);
			combined.set(nonce, 0);
			combined.set(ciphertext, nonce.length);
			return META_PREFIX + encodeBase64Url(combined);
		},
		async unprotect(stored) {
			if (!stored.startsWith(META_PREFIX)) return stored;
			const combined = decodeBase64(stored.slice(META_PREFIX.length));
			if (combined.length <= NONCE_BYTES) {
				throw new Error("corrupted encrypted metadata value");
			}
			const nonce = combined.subarray(0, NONCE_BYTES);
			const ciphertext = combined.subarray(NONCE_BYTES);
			const plain = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
				null,
				ciphertext,
				"meta-v1",
				nonce,
				await key(),
			);
			return utf8Decode(plain);
		},
		async protectBytes(raw) {
			const nonce = await getRandomBytesAsync(NONCE_BYTES);
			const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
				raw,
				"meta-bin-v1",
				null,
				nonce,
				await key(),
			);
			const out = new Uint8Array(
				BINARY_PREFIX.length + nonce.length + ciphertext.length,
			);
			out.set(BINARY_PREFIX, 0);
			out.set(nonce, BINARY_PREFIX.length);
			out.set(ciphertext, BINARY_PREFIX.length + nonce.length);
			return out;
		},
		async unprotectBytes(stored) {
			if (stored.length < BINARY_PREFIX.length + NONCE_BYTES + 16) {
				return stored;
			}
			for (let i = 0; i < BINARY_PREFIX.length; i += 1) {
				if (stored[i] !== BINARY_PREFIX[i]) return stored;
			}
			const nonce = stored.subarray(
				BINARY_PREFIX.length,
				BINARY_PREFIX.length + NONCE_BYTES,
			);
			const ciphertext = stored.subarray(BINARY_PREFIX.length + NONCE_BYTES);
			return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
				null,
				ciphertext,
				"meta-bin-v1",
				nonce,
				await key(),
			);
		},
	};
}

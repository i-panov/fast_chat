import type { CryptoPort } from "@fastchat/shared/ports/crypto";
import sodium from "libsodium-wrappers";

function ownBytes(data: Uint8Array): Uint8Array<ArrayBuffer> {
	return new Uint8Array(data);
}

// Web crypto adapter: libsodium-wrappers for all libsodium primitives and
// WebCrypto for PBKDF2-SHA256 / SHA-256. Every output is converted to a
// plain Uint8Array so no Buffer/wasm view leaks into the shared protocol.
export const webCrypto: CryptoPort = {
	async init() {
		await sodium.ready;
	},
	randomUUID() {
		const cryptoObj = globalThis.crypto as Crypto | undefined;
		if (typeof cryptoObj?.randomUUID === "function") {
			return cryptoObj.randomUUID();
		}
		if (typeof cryptoObj?.getRandomValues !== "function") {
			throw new Error("crypto.getRandomValues is unavailable");
		}
		const bytes = new Uint8Array(16);
		cryptoObj.getRandomValues(bytes);
		// RFC 4122 version 4 + variant bits.
		bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
		bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
		const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
			"",
		);
		return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
	},
	signKeypair() {
		const pair = sodium.crypto_sign_keypair();
		return {
			publicKey: Uint8Array.from(pair.publicKey),
			privateKey: Uint8Array.from(pair.privateKey),
		};
	},
	signKeypairFromSeed(seed) {
		const pair = sodium.crypto_sign_seed_keypair(seed);
		return {
			publicKey: Uint8Array.from(pair.publicKey),
			privateKey: Uint8Array.from(pair.privateKey),
		};
	},
	boxKeypair() {
		const pair = sodium.crypto_box_keypair();
		return {
			publicKey: Uint8Array.from(pair.publicKey),
			privateKey: Uint8Array.from(pair.privateKey),
		};
	},
	boxPublicKeyFromPrivate(privateKey) {
		return Uint8Array.from(sodium.crypto_scalarmult_base(privateKey));
	},
	signDetached(message, privateKey) {
		return Uint8Array.from(sodium.crypto_sign_detached(message, privateKey));
	},
	verifySignDetached(signature, message, publicKey) {
		return sodium.crypto_sign_verify_detached(signature, message, publicKey);
	},
	boxEasy(plaintext, nonce, recipientPublicKey, senderPrivateKey) {
		return Uint8Array.from(
			sodium.crypto_box_easy(
				plaintext,
				nonce,
				recipientPublicKey,
				senderPrivateKey,
			),
		);
	},
	boxOpenEasy(ciphertext, nonce, senderPublicKey, recipientPrivateKey) {
		return Uint8Array.from(
			sodium.crypto_box_open_easy(
				ciphertext,
				nonce,
				senderPublicKey,
				recipientPrivateKey,
			),
		);
	},
	boxSeal(plaintext, recipientPublicKey) {
		return Uint8Array.from(
			sodium.crypto_box_seal(plaintext, recipientPublicKey),
		);
	},
	boxSealOpen(ciphertext, recipientPublicKey, recipientPrivateKey) {
		return Uint8Array.from(
			sodium.crypto_box_seal_open(
				ciphertext,
				recipientPublicKey,
				recipientPrivateKey,
			),
		);
	},
	aeadEncrypt(plaintext, additionalData, nonce, key) {
		return Uint8Array.from(
			sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
				plaintext,
				additionalData,
				null,
				nonce,
				key,
			),
		);
	},
	aeadDecrypt(ciphertext, additionalData, nonce, key) {
		return Uint8Array.from(
			sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
				null,
				ciphertext,
				additionalData,
				nonce,
				key,
			),
		);
	},
	generichash(outLen, data, key) {
		return Uint8Array.from(
			sodium.crypto_generichash(outLen, data, key ?? null),
		);
	},
	randomBytes(length) {
		return Uint8Array.from(sodium.randombytes_buf(length));
	},
	async sha256(data) {
		const digest = await crypto.subtle.digest("SHA-256", ownBytes(data));
		return new Uint8Array(digest);
	},
	async pbkdf2Sha256(password, salt, iterations, keyBytes) {
		const material = await crypto.subtle.importKey(
			"raw",
			ownBytes(password),
			"PBKDF2",
			false,
			["deriveBits"],
		);
		const bits = await crypto.subtle.deriveBits(
			{ name: "PBKDF2", hash: "SHA-256", salt: ownBytes(salt), iterations },
			material,
			keyBytes * 8,
		);
		return new Uint8Array(bits);
	},
};

import type { CryptoPort } from "@fastchat/shared/ports/crypto";
import { utf8Decode } from "@fastchat/shared/utils/utf8";
import { randomUUID } from "expo-crypto";
import sodium from "react-native-libsodium";
import * as QuickCrypto from "react-native-quick-crypto";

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
	async pbkdf2Sha256(password, salt, iterations, keyBytes) {
		return ownBytes(
			QuickCrypto.pbkdf2Sync(password, salt, iterations, keyBytes, "sha256"),
		);
	},
};

import type { FileKey } from "../types/api.ts";

// Crypto primitives required by the shared protocol. The web host wraps
// libsodium-wrappers + WebCrypto; a native host can swap in JSI bindings
// without changing any protocol code. Optional file operations let a host
// offload chunked hashing/encryption/decryption to a worker thread; when they
// are absent the shared code runs the streaming fallback on the caller thread.
export interface KeyPairBytes {
	publicKey: Uint8Array;
	privateKey: Uint8Array;
}

export interface CryptoPort {
	/** Resolve once the underlying implementation is ready. */
	init(): Promise<void>;
	randomUUID(): string;
	signKeypair(): KeyPairBytes;
	signKeypairFromSeed(seed: Uint8Array): KeyPairBytes;
	boxKeypair(): KeyPairBytes;
	/** X25519 public half derived from a private key, when the host supports it. */
	boxPublicKeyFromPrivate?(privateKey: Uint8Array): Uint8Array;
	signDetached(message: Uint8Array, privateKey: Uint8Array): Uint8Array;
	verifySignDetached(
		signature: Uint8Array,
		message: Uint8Array,
		publicKey: Uint8Array,
	): boolean;
	boxEasy(
		plaintext: Uint8Array,
		nonce: Uint8Array,
		recipientPublicKey: Uint8Array,
		senderPrivateKey: Uint8Array,
	): Uint8Array;
	boxOpenEasy(
		ciphertext: Uint8Array,
		nonce: Uint8Array,
		senderPublicKey: Uint8Array,
		recipientPrivateKey: Uint8Array,
	): Uint8Array;
	boxSeal(plaintext: Uint8Array, recipientPublicKey: Uint8Array): Uint8Array;
	boxSealOpen(
		ciphertext: Uint8Array,
		recipientPublicKey: Uint8Array,
		recipientPrivateKey: Uint8Array,
	): Uint8Array;
	aeadEncrypt(
		plaintext: Uint8Array,
		additionalData: Uint8Array | null,
		nonce: Uint8Array,
		key: Uint8Array,
	): Uint8Array;
	aeadDecrypt(
		ciphertext: Uint8Array,
		additionalData: Uint8Array | null,
		nonce: Uint8Array,
		key: Uint8Array,
	): Uint8Array;
	generichash(outLen: number, data: Uint8Array, key?: Uint8Array): Uint8Array;
	randomBytes(length: number): Uint8Array;
	sha256(data: Uint8Array): Promise<Uint8Array>;
	hashBlob?(blob: Blob): Promise<string>;
	hashAndEncryptFileBlob?(
		blob: Blob,
		fileKey: FileKey,
	): Promise<{ plaintextHash: string; ciphertext: Blob }>;
	encryptFileBlob?(blob: Blob, fileKey: FileKey): Promise<Blob>;
	decryptFileBlob?(
		blob: Blob,
		fileKey: FileKey,
		mimeType?: string,
	): Promise<Blob>;
	pbkdf2Sha256(
		password: Uint8Array,
		salt: Uint8Array,
		iterations: number,
		keyBytes: number,
	): Promise<Uint8Array>;
}

export const BOX_NONCE_BYTES = 24;
export const AEAD_XCHACHA20_NONCE_BYTES = 24;

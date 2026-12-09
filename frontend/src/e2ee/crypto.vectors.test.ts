import sodium from "libsodium-wrappers";
import { describe, expect, it } from "vitest";
import {
	decodeBase64,
	decryptContent,
	type EncryptedContent,
	encryptContent,
	ensureSodium,
} from "./crypto.ts";

// Fixed vectors for the content AEAD (XChaCha20-Poly1305-IETF).
// libsodium is deterministic for a fixed key+nonce, so the ciphertext bytes
// below pin the algorithm, the JSON serialisation, and the AAD wiring: any
// change in what gets encrypted (or how) breaks the exact match.
//
// Generated with libsodium-wrappers:
//   key   = bytes(0x01..0x20)
//   nonce = bytes(0xA0..0xB7)
//   plaintext = '{"text":"vector plaintext"}'
//   aad   = 'chat1|m1|alice:test|'
const VECTOR_KEY_B64 =
	// biome-ignore lint/security/noSecrets: fixed test vector, not a credential
	"AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA";
// biome-ignore lint/security/noSecrets: fixed test vector, not a credential
const VECTOR_NONCE_B64 = "oKGio6SlpqeoqaqrrK2ur7CxsrO0tba3";
const VECTOR_AAD = "chat1|m1|alice:test|";
const VECTOR_CIPHERTEXT_B64 =
	"_xDxetuGpRuCem6bWgDwFNtnC-pMT3y61hW75dtkeUf-Y_o0dXZURyYTlw";

function flipBit(data: Uint8Array, index: number): Uint8Array {
	const out = new Uint8Array(data);
	out[index] = (out[index] ?? 0) ^ 0x01;
	return out;
}

describe("content AEAD fixed vectors", () => {
	it("encrypts fixed key/nonce/plaintext to the exact bytes", async () => {
		await ensureSodium();
		const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
			sodium.from_string(JSON.stringify({ text: "vector plaintext" })),
			sodium.from_string(VECTOR_AAD),
			null,
			decodeBase64(VECTOR_NONCE_B64),
			decodeBase64(VECTOR_KEY_B64),
		);

		expect(sodium.to_base64(ciphertext)).toBe(VECTOR_CIPHERTEXT_B64);
	});

	it("round-trips the fixed vector through decryptContent", async () => {
		const encrypted: EncryptedContent = {
			v: 1,
			nonce: VECTOR_NONCE_B64,
			ciphertext: VECTOR_CIPHERTEXT_B64,
		};

		await expect(
			decryptContent(encrypted, decodeBase64(VECTOR_KEY_B64), VECTOR_AAD),
		).resolves.toEqual({ text: "vector plaintext" });
	});

	it("round-trips encryptContent output through decryptContent", async () => {
		await ensureSodium();
		const key = decodeBase64(VECTOR_KEY_B64);
		const content = { text: "round trip", location: { lat: 1, lng: 2 } };

		const encrypted = await encryptContent(content, key, VECTOR_AAD);

		await expect(decryptContent(encrypted, key, VECTOR_AAD)).resolves.toEqual(
			content,
		);
	});

	it("rejects a bit-flip in the ciphertext body", async () => {
		const raw = decodeBase64(VECTOR_CIPHERTEXT_B64);
		const tampered: EncryptedContent = {
			v: 1,
			nonce: VECTOR_NONCE_B64,
			ciphertext: sodium.to_base64(flipBit(raw, 0)),
		};

		await expect(
			decryptContent(tampered, decodeBase64(VECTOR_KEY_B64), VECTOR_AAD),
		).rejects.toThrow();
	});

	it("rejects a bit-flip in the authentication tag", async () => {
		const raw = decodeBase64(VECTOR_CIPHERTEXT_B64);
		const tampered: EncryptedContent = {
			v: 1,
			nonce: VECTOR_NONCE_B64,
			ciphertext: sodium.to_base64(flipBit(raw, raw.length - 1)),
		};

		await expect(
			decryptContent(tampered, decodeBase64(VECTOR_KEY_B64), VECTOR_AAD),
		).rejects.toThrow();
	});

	it("rejects the vector under a different binding (AAD)", async () => {
		const encrypted: EncryptedContent = {
			v: 1,
			nonce: VECTOR_NONCE_B64,
			ciphertext: VECTOR_CIPHERTEXT_B64,
		};

		// The same bytes moved to another chat/message must not decrypt:
		// the binding travels as AEAD associated data.
		await expect(
			decryptContent(
				encrypted,
				decodeBase64(VECTOR_KEY_B64),
				"chat-other|m1|alice:test|",
			),
		).rejects.toThrow();
	});
});

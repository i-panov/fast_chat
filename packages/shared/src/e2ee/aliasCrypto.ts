import { getCrypto } from "../runtime.ts";
import { decodeBase64, encodeBase64Url } from "../utils/base64.ts";
import { utf8Decode, utf8Encode } from "../utils/utf8.ts";
import { ensureSodium, type KeyPair } from "./crypto.ts";

const AUTHENTICATED_PREFIX = "v2.";

// Contact aliases are encrypted to the account's own master encryption key and
// authenticated with that same key pair (crypto_box_easy sender == recipient).
// The anonymous box_seal primitive allowed anyone holding the public key, the
// server included, to replace an alias silently; the authenticated format
// keeps legacy aliases readable while rejecting server-forged ones.
export async function sealContactAlias(
	alias: string,
	keyPair: KeyPair,
): Promise<string> {
	await ensureSodium();
	const nonce = getCrypto().randomBytes(24);
	const sealed = getCrypto().boxEasy(
		utf8Encode(alias),
		nonce,
		decodeBase64(keyPair.publicKey),
		decodeBase64(keyPair.privateKey),
	);
	return `${AUTHENTICATED_PREFIX}${encodeBase64Url(nonce)}.${encodeBase64Url(sealed)}`;
}

export async function openContactAlias(
	ciphertext: string,
	keyPair: KeyPair,
): Promise<string | null> {
	await ensureSodium();
	try {
		if (ciphertext.startsWith(AUTHENTICATED_PREFIX)) {
			const rest = ciphertext.slice(AUTHENTICATED_PREFIX.length);
			const dot = rest.indexOf(".");
			if (dot <= 0 || dot === rest.length - 1) return null;
			const nonce = decodeBase64(rest.slice(0, dot));
			const body = decodeBase64(rest.slice(dot + 1));
			if (nonce.length !== 24) return null;
			const opened = getCrypto().boxOpenEasy(
				body,
				nonce,
				decodeBase64(keyPair.publicKey),
				decodeBase64(keyPair.privateKey),
			);
			return utf8Decode(opened);
		}
		// Legacy format: anonymous sealed box. Still accepted so aliases saved
		// before the format upgrade stay readable.
		const opened = getCrypto().boxSealOpen(
			decodeBase64(ciphertext),
			decodeBase64(keyPair.publicKey),
			decodeBase64(keyPair.privateKey),
		);
		return utf8Decode(opened);
	} catch {
		return null;
	}
}

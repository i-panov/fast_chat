import { getCrypto } from "../runtime.ts";
import { decodeBase64, encodeBase64Url } from "../utils/base64.ts";
import { utf8Decode, utf8Encode } from "../utils/utf8.ts";
import { ensureSodium, type KeyPair } from "./crypto.ts";

// Contact aliases are sealed to the account's own master encryption key.
// Only a device restored from the same key backup can open them; the server
// stores an opaque base64 blob and never sees the plaintext alias.
export async function sealContactAlias(
	alias: string,
	keyPair: KeyPair,
): Promise<string> {
	await ensureSodium();
	const sealed = getCrypto().boxSeal(
		utf8Encode(alias),
		decodeBase64(keyPair.publicKey),
	);
	return encodeBase64Url(sealed);
}

export async function openContactAlias(
	ciphertext: string,
	keyPair: KeyPair,
): Promise<string | null> {
	await ensureSodium();
	try {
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

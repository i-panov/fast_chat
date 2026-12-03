import sodium from "libsodium-wrappers";
import {
	type Envelope,
	ensureSodium,
	type KeyPair,
	openMessageKeyV2,
	sealMessageKey,
} from "../e2ee/crypto.ts";

// GroupCallEnvelope is one call key sealed to one account. senderKey is the
// public half of the publisher's X25519 key: without it a recipient cannot
// authenticate the envelope.
export interface GroupCallEnvelope extends Envelope {
	senderKey: string;
}

export interface GroupCallKeyRecipient {
	keyId: string;
	publicKey: string;
	keyVersion: number;
}

export interface GroupCallKeyOwner extends KeyPair {
	keyId: string;
}

export const GROUP_CALL_KEY_BYTES = 32;

// generateGroupCallKey returns a fresh random call key. The key lives only in
// memory: the server stores the envelopes, never this value.
export async function generateGroupCallKey(): Promise<Uint8Array> {
	await ensureSodium();

	return sodium.randombytes_buf(GROUP_CALL_KEY_BYTES);
}

// sealGroupCallKey wraps the call key for every current recipient using the
// same audited primitive as message keys.
export async function sealGroupCallKey(
	key: Uint8Array,
	recipients: GroupCallKeyRecipient[],
	owner: GroupCallKeyOwner,
): Promise<GroupCallEnvelope[]> {
	const envelopes = await sealMessageKey(key, recipients, owner);

	return envelopes.map((envelope) => ({
		...envelope,
		senderKey: owner.publicKey,
	}));
}

// openGroupCallKey finds this account's envelope and opens it. A missing
// envelope or a tampered one returns null: the caller must rekey, never fall
// back to plaintext.
export async function openGroupCallKey(
	envelopes: GroupCallEnvelope[],
	owner: GroupCallKeyOwner,
): Promise<Uint8Array | null> {
	const mine = envelopes.find((envelope) => envelope.keyId === owner.keyId);
	if (mine === undefined || mine.senderKey === "") return null;

	try {
		return await openMessageKeyV2(mine, mine.senderKey, owner.privateKey);
	} catch {
		return null;
	}
}

// nextGroupCallKeyVersion makes the next publication monotonic. The server
// rejects anything that is not greater than the stored version.
export function nextGroupCallKeyVersion(latest: number | undefined): number {
	return (latest ?? 0) + 1;
}

// supportsEncodedTransforms reports whether the browser can run the LiveKit
// E2EE worker. Firefox and WebKit only gained the API later; a false result
// must block the call instead of silently sending plaintext.
export function supportsEncodedTransforms(): boolean {
	if (typeof window === "undefined") return false;
	if ("RTCRtpScriptTransform" in window) return true;

	return (
		typeof RTCRtpSender !== "undefined" &&
		"createEncodedStreams" in RTCRtpSender.prototype
	);
}

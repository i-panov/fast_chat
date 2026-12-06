import sodium from "libsodium-wrappers";
import {
	type Envelope,
	ensureSodium,
	type IdentityKeyPair,
	type KeyPair,
	openMessageKeyV2,
	sealMessageKey,
	signSenderBinding,
	verifySenderBinding,
} from "../e2ee/crypto.ts";
import { pinSenderIdentity } from "../e2ee/identityTrust.ts";

// GroupCallEnvelope is one call key sealed to one account. senderKey is the
// public half of the publisher's X25519 key: without it a recipient cannot
// authenticate the envelope.
export interface GroupCallEnvelope extends Envelope {
	// The publishing account, not the recipient (keyId). Pinning needs the
	// real sender, otherwise the same recipient id collects identities from
	// every publisher and the second publisher looks like a key swap.
	senderId: string;
	senderKey: string;
	// The publisher's account identity signs the envelope binding. Without
	// it the server could substitute its own senderKey and key.
	identityKey: string;
	identitySig: string;
}

export interface GroupCallKeyRecipient {
	keyId: string;
	publicKey: string;
	keyVersion: number;
}

export interface GroupCallKeyOwner extends KeyPair {
	keyId: string;
	identity: IdentityKeyPair;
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
	binding: string,
): Promise<GroupCallEnvelope[]> {
	const envelopes = await sealMessageKey(key, recipients, owner);
	const identitySig = await signSenderBinding(
		owner.identity,
		senderBinding(binding, owner.keyId),
		owner.publicKey,
	);

	return envelopes.map((envelope) => ({
		...envelope,
		senderId: owner.keyId,
		senderKey: owner.publicKey,
		identityKey: owner.identity.publicKey,
		identitySig,
	}));
}

// openGroupCallKey finds this account's envelope and opens it. A missing
// envelope or a tampered one returns null: the caller must rekey, never fall
// back to plaintext.
export async function openGroupCallKey(
	envelopes: GroupCallEnvelope[],
	owner: GroupCallKeyOwner,
	binding: string,
	allowedSenders: readonly string[],
): Promise<Uint8Array | null> {
	const mine = envelopes.find((envelope) => envelope.keyId === owner.keyId);
	if (
		mine === undefined ||
		mine.senderId === "" ||
		mine.senderKey === "" ||
		mine.identityKey === "" ||
		mine.identitySig === ""
	) {
		return null;
	}
	// Only a chat member may publish a call key. Without this check the server
	// could sign with an identity of its own and pick an id that has no pin.
	if (!allowedSenders.includes(mine.senderId)) return null;

	try {
		if (
			!(await verifySenderBinding(
				mine.identityKey,
				senderBinding(binding, mine.senderId),
				mine.senderKey,
				mine.identitySig,
			))
		) {
			return null;
		}
		// Pin the sender identity on first use; a server-generated key must
		// not silently replace a known sender.
		await pinSenderIdentity(mine.senderId, mine.identityKey, owner.keyId);

		return await openMessageKeyV2(mine, mine.senderKey, owner.privateKey);
	} catch {
		return null;
	}
}

function senderBinding(binding: string, senderId: string): string {
	return `${binding}:${senderId}`;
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

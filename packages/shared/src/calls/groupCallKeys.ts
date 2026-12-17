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
import { getCrypto } from "../runtime.ts";

export interface GroupCallEnvelope extends Envelope {
	senderId: string;
	senderKey: string;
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

export async function generateGroupCallKey(): Promise<Uint8Array> {
	await ensureSodium();
	return getCrypto().randomBytes(GROUP_CALL_KEY_BYTES);
}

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
		await pinSenderIdentity(mine.senderId, mine.identityKey, owner.keyId);
		return await openMessageKeyV2(mine, mine.senderKey, owner.privateKey);
	} catch {
		return null;
	}
}

function senderBinding(binding: string, senderId: string): string {
	return `${binding}:${senderId}`;
}

export function nextGroupCallKeyVersion(latest: number | undefined): number {
	return (latest ?? 0) + 1;
}

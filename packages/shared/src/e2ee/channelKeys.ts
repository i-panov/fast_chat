import { ApiError, getChannelKeys, putChannelKey } from "../api/index.ts";
import type {
	ChannelKeyEnvelope,
	ChannelKeyInfo,
	Chat,
	MemberInfo,
} from "../types/api.ts";
import {
	type ChannelKeyPair,
	channelKeyBinding,
	generateChannelKeyPair,
	openChannelBox,
	sealChannelBox,
	signSenderBinding,
	verifySenderBinding,
} from "./crypto.ts";
import { pinSenderIdentity } from "./identityTrust.ts";
import {
	ensureAccountKeys,
	ensureIdentityKeys,
	getKeyHistory,
	getMyKeyVersion,
	getRecipientDeviceKeys,
} from "./keys.ts";

// ChannelKeyMaterial is one opened channel key version: the public halves from
// the server record and the private halves opened from this admin's envelope.
export interface ChannelKeyMaterial extends ChannelKeyPair {
	version: number;
}

interface ChannelKeySecret {
	signPrivateKey: string;
	boxPrivateKey: string;
	signPublicKey: string;
	boxPublicKey: string;
}

const MAX_KEY_PUBLISH_ATTEMPTS = 3;

// adminIdsOf collects the channel owner and every admin from the member list.
// The owner is added from chat.ownerId as well so an older cached roster with
// empty roles still includes them.
export function channelAdminIds(
	chat: Pick<Chat, "ownerId">,
	members: Iterable<MemberInfo>,
): string[] {
	const ids = new Set<string>();
	if (chat.ownerId !== "") ids.add(chat.ownerId);
	for (const member of members) {
		if (member.role === "owner" || member.role === "admin") {
			ids.add(member.id);
		}
	}
	return [...ids].sort();
}

function envelopeRecipientIds(envelopes: ChannelKeyEnvelope[]): string[] {
	return [...new Set(envelopes.map((envelope) => envelope.keyId))].sort();
}

function sameIds(left: string[], right: string[]): boolean {
	return (
		left.length === right.length &&
		left.every((value, index) => value === right[index])
	);
}

async function openChannelKeyRecord(
	record: ChannelKeyInfo,
	myId: string,
	myKeys: { publicKey: string; privateKey: string },
): Promise<ChannelKeyMaterial> {
	if (
		record.createdBy === "" ||
		record.publisherKey === undefined ||
		record.publisherIdentityKey === undefined ||
		record.publisherIdentitySig === undefined
	) {
		throw new Error("channel key is missing its publisher binding");
	}
	const binding = channelKeyBinding({
		chatId: record.chatId,
		version: record.version,
		signPublicKey: record.signPublicKey,
		boxPublicKey: record.boxPublicKey,
	});
	if (
		!(await verifySenderBinding(
			record.publisherIdentityKey,
			binding,
			record.publisherKey,
			record.publisherIdentitySig,
		))
	) {
		throw new Error("channel key publisher signature is invalid");
	}
	await pinSenderIdentity(record.createdBy, record.publisherIdentityKey, myId);

	const envelope = record.envelopes?.find((item) => item.keyId === myId);
	if (envelope === undefined) {
		throw new Error("channel key has no envelope for this admin");
	}

	const currentVersion = await getMyKeyVersion();
	const history =
		envelope.keyVersion === currentVersion ? [] : await getKeyHistory();
	const candidates = [
		history.find((entry) => entry.version === envelope.keyVersion)?.keyPair,
		myKeys,
	].filter(
		(item): item is { publicKey: string; privateKey: string } =>
			item !== undefined,
	);

	for (const candidate of candidates) {
		try {
			const raw = await openChannelBox(
				envelope.box,
				candidate.publicKey,
				candidate.privateKey,
			);
			const secret = JSON.parse(raw) as Partial<ChannelKeySecret>;
			if (
				secret.signPrivateKey === undefined ||
				secret.boxPrivateKey === undefined
			) {
				continue;
			}
			if (
				secret.signPublicKey !== undefined &&
				secret.signPublicKey !== record.signPublicKey
			) {
				continue;
			}
			if (
				secret.boxPublicKey !== undefined &&
				secret.boxPublicKey !== record.boxPublicKey
			) {
				continue;
			}
			return {
				version: record.version,
				signPublicKey: record.signPublicKey,
				signPrivateKey: secret.signPrivateKey,
				boxPublicKey: record.boxPublicKey,
				boxPrivateKey: secret.boxPrivateKey,
			};
		} catch {
			// Try the next key version candidate.
		}
	}

	throw new Error("channel key envelope could not be opened");
}

async function publishChannelKeyVersion(
	token: string,
	chatId: string,
	version: number,
	adminIds: string[],
	myId: string,
	myKeys: { publicKey: string; privateKey: string },
	identity: { publicKey: string; privateKey: string },
): Promise<void> {
	const deviceKeys = await getRecipientDeviceKeys(token, adminIds);
	const currentVersion = await getMyKeyVersion();
	const recipients: Array<{
		keyId: string;
		publicKey: string;
		keyVersion: number;
	}> = [];
	for (const adminId of adminIds) {
		if (adminId === myId) {
			recipients.push({
				keyId: adminId,
				publicKey: myKeys.publicKey,
				keyVersion: currentVersion,
			});
			continue;
		}
		const key = deviceKeys.get(adminId)?.[0];
		if (key === undefined || key.publicKey === "") {
			throw new Error(`missing channel key for admin ${adminId}`);
		}
		recipients.push(key);
	}

	const pair = await generateChannelKeyPair();
	const secret: ChannelKeySecret = {
		signPrivateKey: pair.signPrivateKey,
		boxPrivateKey: pair.boxPrivateKey,
		signPublicKey: pair.signPublicKey,
		boxPublicKey: pair.boxPublicKey,
	};
	const secretJSON = JSON.stringify(secret);
	const envelopes: ChannelKeyEnvelope[] = [];
	for (const recipient of recipients) {
		envelopes.push({
			keyId: recipient.keyId,
			keyVersion: recipient.keyVersion,
			box: await sealChannelBox(secretJSON, recipient.publicKey),
		});
	}

	const binding = channelKeyBinding({
		chatId,
		version,
		signPublicKey: pair.signPublicKey,
		boxPublicKey: pair.boxPublicKey,
	});
	const publisherIdentitySig = await signSenderBinding(
		identity,
		binding,
		myKeys.publicKey,
	);

	await putChannelKey(token, chatId, {
		version,
		signPublicKey: pair.signPublicKey,
		boxPublicKey: pair.boxPublicKey,
		envelopes,
		publisherKey: myKeys.publicKey,
		publisherIdentityKey: identity.publicKey,
		publisherIdentitySig,
	});
}

// loadOrRotateChannelKey returns the latest channel key for an admin writer.
// It rotates the key when the admin roster changed (promotion, demotion,
// removal or a newly added bot admin), because only a fresh version can drop
// a removed admin from the envelope list.
export async function loadOrRotateChannelKey(
	token: string,
	chatId: string,
	adminIds: string[],
	myId: string,
): Promise<ChannelKeyMaterial> {
	const myKeys = await ensureAccountKeys(token);
	const identity = await ensureIdentityKeys();

	for (let attempt = 0; attempt < MAX_KEY_PUBLISH_ATTEMPTS; attempt += 1) {
		const { keys } = await getChannelKeys(token, chatId);
		const sorted = [...keys].sort((a, b) => a.version - b.version);
		const latest = sorted.at(-1);
		if (latest !== undefined) {
			const recipients = envelopeRecipientIds(latest.envelopes ?? []);
			if (sameIds(recipients, adminIds)) {
				try {
					return await openChannelKeyRecord(latest, myId, myKeys);
				} catch {
					// The envelope is missing or unreadable despite matching ids
					// (for example this device rotated its account key). Rotate
					// below so this admin gets a fresh envelope.
				}
			}
		}

		const nextVersion = (latest?.version ?? 0) + 1;
		try {
			await publishChannelKeyVersion(
				token,
				chatId,
				nextVersion,
				adminIds,
				myId,
				myKeys,
				identity,
			);
		} catch (err) {
			if (err instanceof ApiError && err.status === 409) {
				continue;
			}
			throw err;
		}
	}

	throw new Error("could not publish a channel key version");
}

// rotateChannelKeyForChat is the best-effort call after a channel roster or
// role change. A failure is not fatal: the next post detects the stale
// envelope list and rotates again before sending.
export async function rotateChannelKeyForChat(
	token: string,
	chat: Chat,
	myId: string,
): Promise<void> {
	if (chat.type !== "channel" || chat.encryptionMode !== "e2ee") return;
	const adminIds = channelAdminIds(chat, chat.members);
	if (!adminIds.includes(myId)) return;
	try {
		await loadOrRotateChannelKey(token, chat.id, adminIds, myId);
	} catch (err) {
		console.warn("channel key rotation failed:", err);
	}
}

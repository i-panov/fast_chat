import { ApiError, getChannelKeys, putChannelKey } from "../api/index.ts";
import { getSession } from "../runtime.ts";
import { metaRepo } from "../storage.ts";
import type {
	ChannelKeyEnvelope,
	ChannelKeyInfo,
	Chat,
	MemberInfo,
} from "../types/api.ts";
import {
	type ChannelKeyPair,
	channelKeyBinding,
	deriveChannelSecretPublicKeys,
	generateChannelKeyPair,
	openChannelBox,
	samePublicKey,
	sealChannelBox,
	signSenderBinding,
	verifySenderBinding,
} from "./crypto.ts";
import {
	pinSenderIdentity,
	SenderIdentityChangedError,
} from "./identityTrust.ts";
import { getAccountScope } from "./keyLocks.ts";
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

// Pinned public halves of one channel key version. The first version seen is
// pinned on TOFU; a later post claiming another version must match the
// published record (and its publisher identity signature when the server
// exposes it to admins).
interface PinnedChannelKey {
	version: number;
	signPublicKey: string;
	boxPublicKey: string;
}

function channelKeyPinKey(chatId: string, version: number): string {
	return `e2ee.channelKey.${chatId}.${version}`;
}

function pinnedChannelKey(value: unknown): PinnedChannelKey | null {
	if (value === null || typeof value !== "object") return null;
	const record = value as Partial<PinnedChannelKey>;
	if (
		typeof record.version !== "number" ||
		typeof record.signPublicKey !== "string" ||
		typeof record.boxPublicKey !== "string" ||
		record.signPublicKey === "" ||
		record.boxPublicKey === ""
	) {
		return null;
	}
	return {
		version: record.version,
		signPublicKey: record.signPublicKey,
		boxPublicKey: record.boxPublicKey,
	};
}

function hasPublisherFields(record: ChannelKeyInfo): boolean {
	return (
		record.createdBy !== "" ||
		record.publisherKey !== undefined ||
		record.publisherIdentityKey !== undefined ||
		record.publisherIdentitySig !== undefined
	);
}

async function verifyRecordPublisher(
	record: ChannelKeyInfo,
	viewerId: string,
): Promise<boolean> {
	if (!hasPublisherFields(record)) {
		// Subscriber views omit the publisher fields; the public halves are
		// still bound to the version by the pin below.
		return true;
	}
	if (
		record.createdBy === "" ||
		record.publisherKey === undefined ||
		record.publisherIdentityKey === undefined ||
		record.publisherIdentitySig === undefined
	) {
		return false;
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
		return false;
	}
	if (viewerId !== "") {
		try {
			await pinSenderIdentity(
				record.createdBy,
				record.publisherIdentityKey,
				viewerId,
			);
		} catch {
			return false;
		}
	}
	return true;
}

async function pinChannelKeyRecord(
	record: ChannelKeyInfo,
	viewerId: string,
): Promise<boolean> {
	const scope = viewerId === "" ? getAccountScope() : viewerId;
	const key = channelKeyPinKey(record.chatId, record.version);
	const existing = pinnedChannelKey(await metaRepo.getFor(scope, key));
	if (existing !== null) {
		return (
			samePublicKey(existing.signPublicKey, record.signPublicKey) &&
			samePublicKey(existing.boxPublicKey, record.boxPublicKey)
		);
	}
	if (
		typeof record.signPublicKey !== "string" ||
		record.signPublicKey === "" ||
		typeof record.boxPublicKey !== "string" ||
		record.boxPublicKey === ""
	) {
		return false;
	}
	await metaRepo.setNoNotifyFor(scope, key, {
		version: record.version,
		signPublicKey: record.signPublicKey,
		boxPublicKey: record.boxPublicKey,
	} satisfies PinnedChannelKey);
	return true;
}

// verifyChannelPostKey binds a v4 channel post to the channel key version the
// server published for this chat. Without it a malicious server could verify
// a post with a key pair of its own choosing and sign valid-looking messages
// in any E2EE channel.
export async function verifyChannelPostKey(params: {
	chatId: string;
	version: number;
	signPublicKey: string;
	boxPublicKey: string;
	viewerId: string;
}): Promise<boolean> {
	const { chatId, version, signPublicKey, boxPublicKey, viewerId } = params;
	const scope = viewerId === "" ? getAccountScope() : viewerId;
	const pinKey = channelKeyPinKey(chatId, version);
	const existing = pinnedChannelKey(await metaRepo.getFor(scope, pinKey));
	if (existing !== null) {
		return (
			samePublicKey(existing.signPublicKey, signPublicKey) &&
			samePublicKey(existing.boxPublicKey, boxPublicKey)
		);
	}
	let record: ChannelKeyInfo | undefined;
	try {
		const token = (await getSession().getActiveToken()) ?? "";
		const { keys } = await getChannelKeys(token, chatId);
		record = keys.find((item) => item.version === version);
	} catch {
		return false;
	}
	if (record === undefined) return false;
	if (
		!samePublicKey(record.signPublicKey, signPublicKey) ||
		!samePublicKey(record.boxPublicKey, boxPublicKey)
	) {
		return false;
	}
	if (!(await verifyRecordPublisher(record, viewerId))) return false;
	return pinChannelKeyRecord(record, viewerId);
}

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
				typeof secret.signPrivateKey !== "string" ||
				typeof secret.boxPrivateKey !== "string"
			) {
				continue;
			}
			const derived = await deriveChannelSecretPublicKeys({
				signPrivateKey: secret.signPrivateKey,
				boxPrivateKey: secret.boxPrivateKey,
			});
			// The private halves must actually derive the public halves pinned
			// in the publisher-signed record. Comparing only the JSON fields
			// lets the server re-seal a victim's key with its own private keys.
			if (
				derived.signPublicKey === null ||
				!samePublicKey(derived.signPublicKey, record.signPublicKey)
			) {
				continue;
			}
			if (
				derived.boxPublicKey === null
					? !(
							typeof secret.boxPublicKey === "string" &&
							samePublicKey(secret.boxPublicKey, record.boxPublicKey)
						)
					: !samePublicKey(derived.boxPublicKey, record.boxPublicKey)
			) {
				continue;
			}
			if (
				typeof secret.signPublicKey === "string" &&
				!samePublicKey(secret.signPublicKey, record.signPublicKey)
			) {
				continue;
			}
			if (
				typeof secret.boxPublicKey === "string" &&
				!samePublicKey(secret.boxPublicKey, record.boxPublicKey)
			) {
				continue;
			}
			if (!(await pinChannelKeyRecord(record, myId))) continue;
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
				} catch (err) {
					// A changed publisher identity must reach the admin as a
					// trust signal instead of being hidden behind a rotation.
					if (err instanceof SenderIdentityChangedError) throw err;
					if (
						err instanceof Error &&
						err.message === "channel key publisher signature is invalid"
					) {
						throw err;
					}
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

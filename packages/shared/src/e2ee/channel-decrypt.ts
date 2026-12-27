import {
	type ChannelAuthorRecord,
	type EncryptedPayloadV4,
	type KeyPair,
	openChannelBox,
	openChannelBoxBytes,
	verifySenderBinding,
} from "./crypto.ts";
import {
	getKeyHistory,
	getMyKeyVersion,
	reportStaleEnvelopeVersion,
} from "./keys.ts";

async function keyCandidatesForEnvelope(
	key: KeyPair,
	keyVersion: number,
): Promise<KeyPair[]> {
	const currentVersion = await getMyKeyVersion();
	const history = keyVersion === currentVersion ? [] : await getKeyHistory();
	const versioned =
		history.find((entry) => entry.version === keyVersion)?.keyPair ?? null;
	if (versioned !== null && versioned.privateKey !== key.privateKey) {
		return [versioned, key];
	}
	return [key];
}

export async function openChannelMessageKey(
	envelopes: EncryptedPayloadV4["envelopes"],
	userId: string,
	key: KeyPair,
): Promise<{ msgKey: Uint8Array; keyVersion: number }> {
	const own = envelopes.filter((envelope) => envelope.keyId === userId);
	const newestVersion =
		own.length > 0
			? Math.max(...own.map((envelope) => envelope.keyVersion))
			: 0;
	for (const envelope of own) {
		const candidates = await keyCandidatesForEnvelope(key, envelope.keyVersion);
		for (const candidate of candidates) {
			try {
				return {
					msgKey: await openChannelBoxBytes(
						envelope.box,
						candidate.publicKey,
						candidate.privateKey,
					),
					keyVersion: envelope.keyVersion,
				};
			} catch {
				// Try the next key version candidate.
			}
		}
	}
	if (newestVersion > (await getMyKeyVersion())) {
		void reportStaleEnvelopeVersion(newestVersion);
	}
	throw new Error("no channel envelope for this key");
}

export async function openChannelAuthor(
	payload: EncryptedPayloadV4,
	userId: string,
	key: KeyPair,
	postBinding: string,
): Promise<ChannelAuthorRecord | null> {
	const envelope = payload.authorEnvelopes.find(
		(item) => item.keyId === userId,
	);
	if (envelope === undefined) return null;

	const candidates = await keyCandidatesForEnvelope(key, envelope.keyVersion);
	for (const candidate of candidates) {
		try {
			const raw = await openChannelBox(
				envelope.box,
				candidate.publicKey,
				candidate.privateKey,
			);
			const author = JSON.parse(raw) as Partial<ChannelAuthorRecord>;
			if (
				typeof author.authorId !== "string" ||
				author.authorId === "" ||
				typeof author.identityKey !== "string" ||
				typeof author.identitySig !== "string"
			) {
				continue;
			}
			const valid = await verifySenderBinding(
				author.identityKey,
				postBinding,
				author.authorId,
				author.identitySig,
			);
			if (!valid) continue;
			return {
				authorId: author.authorId,
				identityKey: author.identityKey,
				identitySig: author.identitySig,
				identityChain: author.identityChain,
			};
		} catch {
			// Try the next key version candidate.
		}
	}
	throw new Error("channel author envelope is invalid");
}

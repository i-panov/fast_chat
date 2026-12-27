/* eslint-disable max-lines -- channel v4 and pairwise v3 encryption share file preparation helpers. */
import { fileExistsByHash, getChatInfo } from "../api/index.ts";
import { chatsRepo, pendingBlobsRepo } from "../repositories.ts";
import { getCrypto, getNetwork, getNotifications } from "../runtime.ts";
import type { Location, MemberInfo } from "../types/api.ts";
import type { PendingBlob } from "../types/storage.ts";
import { utf8Encode } from "../utils/utf8.ts";
import { channelAdminIds, loadOrRotateChannelKey } from "./channelKeys.ts";
import {
	type ChannelPostEnvelope,
	channelAAD,
	channelPostBinding,
	type Envelope,
	encryptContent,
	ensureSodium,
	type FileMeta,
	type IdentityKeyPair,
	samePublicKey,
	sealChannelBox,
	sealChannelBoxBytes,
	sealMessageKey,
	signChannelPost,
	signSenderBinding,
} from "./crypto.ts";
import type { FileKey } from "./file-crypto.ts";
import {
	encryptFileBlob,
	generateFileKey,
	hashAndEncryptFileBlob,
	hashBlob,
} from "./file-crypto.ts";
import {
	ensureAccountKeys,
	ensureIdentityKeys,
	getIdentityChain,
	getMyKeyVersion,
	getRecipientDeviceKeys,
	RecipientKeyChangedError,
	RecoveryRequiredError,
} from "./keys.ts";

export interface EncryptResult {
	ciphertext: string;
	nonce: string;
	envelopes: Envelope[] | ChannelPostEnvelope[];
	version: 3 | 4;
	// v3: account-key envelopes and the identity signature.
	senderKey?: string;
	identityKey?: string;
	identitySig?: string;
	identityChain?: Array<{ from: string; to: string; signature: string }>;
	// v4: anonymous channel post signed by the channel key.
	channelKeyVersion?: number;
	channelSignKey?: string;
	channelBoxKey?: string;
	signature?: string;
	authorEnvelopes?: ChannelPostEnvelope[];
}

// encryptedPayloadJSON renders the wire payload for both encrypted message
// formats. Keeping it in one place stops the send and edit paths from drifting
// apart on the v4 channel fields.
export function encryptedPayloadJSON(result: EncryptResult): string {
	if (result.version === 4) {
		return JSON.stringify({
			v: 4,
			nonce: result.nonce,
			channelKeyVersion: result.channelKeyVersion,
			channelSignKey: result.channelSignKey,
			channelBoxKey: result.channelBoxKey,
			signature: result.signature,
			envelopes: result.envelopes,
			authorEnvelopes: result.authorEnvelopes,
		});
	}
	return JSON.stringify({
		v: 3,
		nonce: result.nonce,
		senderKey: result.senderKey,
		identityKey: result.identityKey,
		identitySig: result.identitySig,
		identityChain: result.identityChain,
		envelopes: result.envelopes,
	});
}

// Message binding authenticated as AEAD associated data. The server may
// reorder or move ciphertext; any change to these fields makes decryption
// fail instead of producing a valid message in the wrong place. The timestamp
// is deliberately not bound: it is assigned by the server after encryption.
export function messageAAD(parts: {
	chatId: string;
	messageId: string;
	fromId: string;
	threadId?: string;
}): string {
	return [
		parts.chatId,
		parts.messageId,
		parts.fromId,
		parts.threadId ?? "",
	].join("|");
}

interface ChannelPostParams {
	token: string;
	chatId: string;
	ownerId: string;
	members: Iterable<MemberInfo>;
	recipients: Array<{
		keyId: string;
		publicKey: string;
		keyVersion: number;
	}>;
	contentBlob: {
		text: string;
		location?: Location;
		fileKeys: Record<string, FileKey>;
		fileMeta?: Record<string, FileMeta>;
	};
	identity: IdentityKeyPair;
	binding: {
		messageId: string;
		fromId: string;
		threadId?: string;
	};
}

async function encryptChannelPost(
	params: ChannelPostParams,
): Promise<EncryptResult> {
	const { token, chatId, ownerId, members, recipients, contentBlob } = params;
	const { identity, binding } = params;
	const adminIds = channelAdminIds({ ownerId }, members);
	const adminSet = new Set(adminIds);
	if (!adminSet.has(binding.fromId)) {
		throw new Error("only channel admins can post");
	}
	const adminRecipients = [
		...new Map(
			recipients
				.filter((recipient) => adminSet.has(recipient.keyId))
				.map((recipient) => [recipient.keyId, recipient]),
		).values(),
	];
	if (adminIds.some((id) => !adminRecipients.some((r) => r.keyId === id))) {
		throw new Error("missing channel admin key");
	}

	const channelKey = await loadOrRotateChannelKey(
		token,
		chatId,
		adminIds,
		binding.fromId,
	);
	const aad = channelAAD({
		chatId,
		messageId: binding.messageId,
		threadId: binding.threadId,
	});
	await ensureSodium();
	const msgKey = getCrypto().randomBytes(32);
	const encrypted = await encryptContent(contentBlob, msgKey, aad);
	const envelopes: ChannelPostEnvelope[] = [];
	for (const recipient of recipients) {
		envelopes.push({
			keyId: recipient.keyId,
			keyVersion: recipient.keyVersion,
			box: await sealChannelBoxBytes(msgKey, recipient.publicKey),
		});
	}
	const postBinding = channelPostBinding({
		aad,
		channelKeyVersion: channelKey.version,
		channelSignKey: channelKey.signPublicKey,
		channelBoxKey: channelKey.boxPublicKey,
		nonce: encrypted.nonce,
		ciphertext: encrypted.ciphertext,
	});
	const authorRecord = JSON.stringify({
		authorId: binding.fromId,
		identityKey: identity.publicKey,
		identitySig: await signSenderBinding(identity, postBinding, binding.fromId),
		identityChain: await getIdentityChain(),
	});
	const authorEnvelopes: ChannelPostEnvelope[] = [];
	for (const recipient of adminRecipients) {
		authorEnvelopes.push({
			keyId: recipient.keyId,
			keyVersion: recipient.keyVersion,
			box: await sealChannelBox(authorRecord, recipient.publicKey),
		});
	}
	return {
		ciphertext: encrypted.ciphertext,
		nonce: encrypted.nonce,
		envelopes,
		version: 4,
		channelKeyVersion: channelKey.version,
		channelSignKey: channelKey.signPublicKey,
		channelBoxKey: channelKey.boxPublicKey,
		signature: await signChannelPost(channelKey.signPrivateKey, postBinding),
		authorEnvelopes,
	};
}

// encryptForChat encrypts the full message content (text, location, file keys)
// to every recipient's public key. The file keys are included in the encrypted
// blob so only recipients can decrypt both the content and the files.
// encryptForChat returns null for caller-actionable cases (no chat/session,
// a member without a key — already notified), rethrows RecoveryRequiredError
// so the UI can prompt for key recovery, and logs + notifies for unexpected
// failures (network/DB/crypto) instead of lumping everything as keyMissing.
export async function encryptForChat(
	token: string | undefined,
	chatId: string,
	content: { text: string; location?: Location },
	fileKeys: Record<string, FileKey>,
	fileMeta?: Record<string, FileMeta>,
	binding?: {
		messageId: string;
		fromId: string;
		threadId?: string;
	},
): Promise<EncryptResult | null> {
	try {
		const chat = await chatsRepo.getById(chatId);
		if (chat === undefined || token === undefined) return null;

		// The local member list can lag behind the server (a member just added
		// by another device): sealing only to the local list would make the
		// message unreadable for the new participant. Merge in the current
		// server list; offline, the cached list is the best available.
		const members = new Map(chat.members.map((m) => [m.id, m]));
		try {
			const { chat: fresh } = await getChatInfo(token, chatId);
			for (const m of fresh.members) members.set(m.id, m);
		} catch {
			// Offline or transient failure: keep the local snapshot.
		}
		const memberIds = [...members.keys()];
		if (memberIds.length === 0) {
			throw new Error("chat has no members");
		}
		const myKeys = await ensureAccountKeys(token);

		const deviceKeys = await getRecipientDeviceKeys(token, memberIds);
		const recipients: Array<{
			keyId: string;
			publicKey: string;
			keyVersion: number;
		}> = [];
		const missing: string[] = [];

		for (const id of memberIds) {
			const devices = deviceKeys.get(id);
			if (devices !== undefined && devices.length > 0) {
				for (const device of devices) {
					if (device.publicKey !== "") {
						recipients.push(device);
					}
				}
			} else {
				missing.push(id);
			}
		}

		// v3 has no unbound format: fail with the real reason before the
		// own-key check below reports a "missing key" for a caller bug.
		if (binding === undefined) {
			throw new Error("v3 encryption requires a message binding");
		}

		// The public-key cache may still hold this device's pre-rotation
		// key. The sender always knows its own current key.
		{
			const ownVersion = await getMyKeyVersion();
			const own = {
				keyId: binding.fromId,
				publicKey: myKeys.publicKey,
				keyVersion: ownVersion,
			};
			const idx = recipients.findIndex((r) => r.keyId === binding.fromId);
			if (idx === -1) recipients.push(own);
			else recipients.splice(idx, 1, own);
			// The own key is known locally even if the server did not return
			// it (deleted row, offline, failed upload).
			const ownMissing = missing.indexOf(binding.fromId);
			if (ownMissing !== -1) missing.splice(ownMissing, 1);
		}
		if (recipients.length === 0) {
			throw new Error("no recipient keys available");
		}

		// Without our own envelope the sender cannot read the message back.
		// This happens when this device's key was revoked or the server lost
		// it; fail closed instead of producing an unreadable message.
		if (
			!recipients.some((device) =>
				samePublicKey(device.publicKey, myKeys.publicKey),
			)
		) {
			throw new Error("own device key is missing from recipients");
		}

		const missingUnique = [...new Set(missing)];
		if (missingUnique.length > 0) {
			const nicks = missingUnique
				.map((id) => members.get(id))
				.filter((m) => m !== undefined)
				.map((m) => `@${m.nick}`)
				.join(", ");
			// Without a connection the missing keys cannot be fetched at all:
			// say so explicitly instead of the generic "no key" error, which
			// reads like key corruption. The text stays in the composer (the
			// sender clears it only on success) for a retry online.
			if (getNetwork().isOnline()) {
				getNotifications().notify(
					nicks === ""
						? "error.encryptionKeyMissing"
						: "error.encryptionKeyMissingMembers",
					nicks === "" ? undefined : { members: nicks },
				);
			} else {
				getNotifications().notify(
					nicks === ""
						? "error.encryptionKeyMissingOffline"
						: "error.encryptionKeyMissingOfflineMembers",
					nicks === "" ? undefined : { members: nicks },
				);
			}
			return null;
		}

		await ensureSodium();
		const msgKey = getCrypto().randomBytes(32);
		const contentBlob = {
			text: content.text,
			location: content.location,
			fileKeys,
			fileMeta,
		};
		const identity = await ensureIdentityKeys();

		let result: EncryptResult;
		if (chat.type === "channel" && chat.encryptionMode === "e2ee") {
			result = await encryptChannelPost({
				token,
				chatId,
				ownerId: chat.ownerId,
				members: members.values(),
				recipients,
				contentBlob,
				identity,
				binding: {
					messageId: binding.messageId,
					fromId: binding.fromId,
					threadId: binding.threadId,
				},
			});
		} else {
			const aad = messageAAD({
				chatId,
				messageId: binding.messageId,
				fromId: binding.fromId,
				threadId: binding.threadId,
			});
			const encrypted = await encryptContent(contentBlob, msgKey, aad);
			const envelopes = await sealMessageKey(msgKey, recipients, myKeys);
			result = {
				ciphertext: encrypted.ciphertext,
				nonce: encrypted.nonce,
				envelopes,
				version: 3,
				senderKey: myKeys.publicKey,
				identityKey: identity.publicKey,
				identitySig: await signSenderBinding(identity, aad, myKeys.publicKey),
				identityChain: await getIdentityChain(),
			};
		}
		if (utf8Encode(JSON.stringify(result)).length > 60000) {
			getNotifications().notify("error.groupTooLarge");
			return null;
		}
		return result;
	} catch (err) {
		// Recovery must surface to the UI, not hide behind a generic notice.
		if (err instanceof RecoveryRequiredError) throw err;
		if (err instanceof RecipientKeyChangedError) {
			// The confirmation dialog is raised by the recipient-key event; do
			// not silently encrypt to the new key.
			getNotifications().notify("error.recipientKeyChanged");
			return null;
		}
		console.warn("encryptForChat failed:", err);
		getNotifications().notify("error.encryptionKeyMissing");
		return null;
	}
}

export interface PreparedFile {
	clientId: string;
	fileKey?: FileKey;
	plaintextHash: string;
	// onServer indicates the file already exists in the account's own files on
	// the server (matched by plaintext hash). No upload is needed; the message
	// only needs the hash.
	onServer?: boolean;
	// duplicate marks a repeated content in the same batch: it reuses the first
	// occurrence's key and upload instead of staging (and uploading) again.
	duplicate?: boolean;
	// fileMeta carries the client-side metadata of the file. It travels inside
	// the encrypted message content, because the server cannot know the type
	// of a file whose content it never sees.
	fileMeta?: FileMeta;
}

// prepareFilePayloads hashes and encrypts each pending file without touching
// IndexedDB and without reading the whole file into memory: the atomic writer
// persists the row, the blobs and the outbox op in one transaction, so there
// is no commit window where blobs exist without their row or a row exists
// without its blobs. Large files are processed in FILE_CHUNK_SIZE slices.
const MIXED_MODE_DUPLICATE_ERROR =
	"cannot attach the same file as both encrypted and plaintext in one message";

export interface PendingFileInput {
	file: Blob;
	originalName: string;
	size: number;
	mimeType: string;
	encrypted?: boolean;
}

export async function prepareFilePayloads<T extends PendingFileInput>(
	pending: T[],
	token: string | undefined,
): Promise<{ prepared: PreparedFile[]; blobs: PendingBlob[] }> {
	const out: PreparedFile[] = [];
	const blobs: PendingBlob[] = [];

	// Dedup key includes the encryption mode: plaintext and encrypted copies
	// of the same bytes have different upload/key semantics and must not
	// alias each other.
	const seenHashes = new Map<string, PreparedFile>();
	const seenSizes = new Set<number>();
	const seenKey = (encrypted: boolean, hash: string): string =>
		`${encrypted ? "encrypted" : "plain"}:${hash}`;

	for (const pf of pending) {
		const clientId = getCrypto().randomUUID();
		const fileMeta: FileMeta = {
			mimeType: pf.mimeType,
			name: pf.originalName,
			size: pf.size,
		};

		if (pf.encrypted === false) {
			const plaintextHash = await hashBlob(pf.file);
			seenSizes.add(pf.file.size);
			if (seenHashes.has(seenKey(true, plaintextHash))) {
				throw new Error(MIXED_MODE_DUPLICATE_ERROR);
			}
			const dedupKey = seenKey(false, plaintextHash);
			const previous = seenHashes.get(dedupKey);
			if (previous !== undefined) {
				// Two identical attachments (a screenshot pasted twice, a file
				// copied under another name) used to abort the whole batch.
				// Reuse the first occurrence's key/upload: one upload, one key,
				// two attachments that both decrypt.
				out.push({
					clientId,
					plaintextHash,
					fileKey: previous.fileKey,
					onServer: previous.onServer,
					duplicate: true,
					fileMeta,
				});
				continue;
			}

			// Only an unencrypted file can skip the upload: its bytes on the
			// server are the bytes of the original file, so a stored copy is
			// interchangeable. An encrypted file uses a fresh key per upload,
			// and the stored ciphertext belongs to the key of the upload that
			// created it, so it is always uploaded again.
			if (token !== undefined) {
				try {
					if (await fileExistsByHash(token, plaintextHash)) {
						const prepared: PreparedFile = {
							clientId,
							plaintextHash,
							onServer: true,
							fileMeta,
						};
						out.push(prepared);
						seenHashes.set(dedupKey, prepared);
						continue;
					}
				} catch {
					// On any error, fall through to upload the file.
				}
			}

			// Unencrypted: store plaintext blob, no file key.
			blobs.push({
				id: clientId,
				blob: pf.file,
				name: pf.originalName,
				mimeType: pf.mimeType,
				size: pf.size,
				plaintextHash,
				encrypted: false,
			});
			const prepared: PreparedFile = { clientId, plaintextHash, fileMeta };
			out.push(prepared);
			seenHashes.set(dedupKey, prepared);
			continue;
		}

		// Encrypted: a file whose exact byte size has not appeared earlier in
		// the batch cannot be a duplicate, so hash and encrypt in one streaming
		// pass. Only a possibly-duplicate file pays a hash pass first, which
		// lets an actual duplicate reuse the first key without encrypting.
		const mayDuplicate = seenSizes.has(pf.file.size);
		seenSizes.add(pf.file.size);
		let plaintextHash: string;
		let fileKey: FileKey;
		let ciphertext: Blob;
		if (mayDuplicate) {
			plaintextHash = await hashBlob(pf.file);
			if (seenHashes.has(seenKey(false, plaintextHash))) {
				throw new Error(MIXED_MODE_DUPLICATE_ERROR);
			}
			const previous = seenHashes.get(seenKey(true, plaintextHash));
			if (previous !== undefined) {
				out.push({
					clientId,
					plaintextHash,
					fileKey: previous.fileKey,
					onServer: previous.onServer,
					duplicate: true,
					fileMeta,
				});
				continue;
			}
			fileKey = await generateFileKey();
			ciphertext = await encryptFileBlob(pf.file, fileKey);
		} else {
			fileKey = await generateFileKey();
			const encrypted = await hashAndEncryptFileBlob(pf.file, fileKey);
			plaintextHash = encrypted.plaintextHash;
			ciphertext = encrypted.ciphertext;
			if (seenHashes.has(seenKey(false, plaintextHash))) {
				throw new Error(MIXED_MODE_DUPLICATE_ERROR);
			}
		}

		blobs.push({
			id: clientId,
			blob: ciphertext,
			// The server stores the multipart filename and declared MIME type.
			// For an encrypted upload it must not learn either: the real name
			// and type travel inside the encrypted fileMeta.
			name: "encrypted",
			mimeType: "application/octet-stream",
			size: pf.size,
			plaintextHash,
			encrypted: true,
		});
		const prepared: PreparedFile = {
			clientId,
			fileKey,
			plaintextHash,
			fileMeta,
		};
		out.push(prepared);
		seenHashes.set(seenKey(true, plaintextHash), prepared);
	}

	return { prepared: out, blobs };
}

// prepareFiles keeps the standalone behavior for callers outside the atomic
// write: compute the payloads, then persist the staged blobs. A persist
// failure cleans up what was staged and rethrows, so a half-persisted batch
// never lingers in the store.
//
// Do not re-adopt this in send paths: useMessageSender uses
// prepareFilePayloads (compute only) plus the atomic writer, so the row,
// the blobs and the outbox op commit together. prepareFiles persists blobs
// ahead of the row, which is exactly the orphan window the atomic write
// closes. Kept for the upload-limit unit tests, which pin its standalone
// contract.
export async function prepareFiles<T extends PendingFileInput>(
	pending: T[],
	token: string | undefined,
): Promise<PreparedFile[]> {
	const { prepared, blobs } = await prepareFilePayloads(pending, token);
	if (blobs.length > 0) {
		try {
			for (const blob of blobs) {
				await pendingBlobsRepo.put(blob);
			}
		} catch (err) {
			await pendingBlobsRepo
				.deleteMany(blobs.map((blob) => blob.id))
				.catch(() => {});
			throw err;
		}
	}
	return prepared;
}

export { buildFileMaps, dropPreparedBlobs } from "./fileMaps.ts";

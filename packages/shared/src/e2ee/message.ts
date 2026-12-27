/* eslint-disable max-lines -- v3/v4 content decryption and reply handling share one parser. */
import {
	chatsRepo,
	messagesRepo,
	threadMessagesRepo,
} from "../repositories.ts";
import { getTranslator } from "../runtime.ts";
import { metaRepo } from "../storage.ts";
import type {
	FileInfo,
	IdentityChangeInfo,
	InlineKeyboardMarkup,
	Message,
} from "../types/api.ts";
import { fileTypeForMime } from "../utils/fileType.ts";
import { openChannelAuthor, openChannelMessageKey } from "./channel-decrypt.ts";
import { verifyChannelPostKey } from "./channelKeys.ts";
import { messageAAD } from "./chat-encrypt.ts";
import {
	channelAAD,
	channelPostBinding,
	decryptContent,
	type EncryptedPayload,
	type EncryptedPayloadV3,
	type EncryptedPayloadV4,
	type FileMeta,
	type KeyPair,
	openMessageKeyV2,
	verifyChannelPost,
	verifySenderBinding,
} from "./crypto.ts";
import type { FileKey } from "./file-crypto.ts";
import {
	pinSenderIdentity,
	SenderIdentityChangedError,
} from "./identityTrust.ts";
import {
	getKeyHistory,
	getMyKeyVersion,
	reportStaleEnvelopeVersion,
} from "./keys.ts";

const UNDECRYPTABLE_I18N_KEY = "message.undecryptable";

// SenderIdentitySignatureInvalidError separates a forged or corrupted identity
// signature from a missing key: the former is a security signal to log, not
// a transient "cannot decrypt yet" state.
export class SenderIdentitySignatureInvalidError extends Error {
	constructor() {
		super("sender identity signature is invalid");
		this.name = "SenderIdentitySignatureInvalidError";
	}
}

function safeMapKey(key: string): boolean {
	return (
		key !== "" &&
		key !== "__proto__" &&
		key !== "constructor" &&
		key !== "prototype"
	);
}

function sanitizeFileKeys(value: unknown): Record<string, FileKey> {
	const out: Record<string, FileKey> = {};
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		return out;
	}
	for (const [hash, raw] of Object.entries(value as Record<string, unknown>)) {
		if (!safeMapKey(hash) || raw === null || typeof raw !== "object") continue;
		const nonce = (raw as { nonce?: unknown }).nonce;
		const key = (raw as { key?: unknown }).key;
		if (
			typeof nonce !== "string" ||
			nonce === "" ||
			typeof key !== "string" ||
			key === ""
		) {
			continue;
		}
		out[hash] = { nonce, key };
	}
	return out;
}

function sanitizeFileMeta(value: unknown): Record<string, FileMeta> {
	const out: Record<string, FileMeta> = {};
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		return out;
	}
	for (const [hash, raw] of Object.entries(value as Record<string, unknown>)) {
		if (!safeMapKey(hash) || raw === null || typeof raw !== "object") continue;
		const mimeType = (raw as { mimeType?: unknown }).mimeType;
		const name = (raw as { name?: unknown }).name;
		const size = (raw as { size?: unknown }).size;
		if (
			typeof mimeType !== "string" ||
			mimeType.length > 255 ||
			typeof name !== "string" ||
			name.length > 512 ||
			typeof size !== "number" ||
			!Number.isFinite(size) ||
			size < 0 ||
			size > Number.MAX_SAFE_INTEGER
		) {
			continue;
		}
		out[hash] = { mimeType, name, size: Math.floor(size) };
	}
	return out;
}

function sanitizeLocation(value: unknown): Message["location"] {
	if (value === null || typeof value !== "object") return;
	const lat = (value as { lat?: unknown }).lat;
	const lng = (value as { lng?: unknown }).lng;
	if (
		typeof lat !== "number" ||
		typeof lng !== "number" ||
		!Number.isFinite(lat) ||
		!Number.isFinite(lng) ||
		lat < -90 ||
		lat > 90 ||
		lng < -180 ||
		lng > 180
	) {
		return;
	}
	return { lat, lng };
}

function sanitizeMarkup(value: unknown): InlineKeyboardMarkup | undefined {
	if (value === null || typeof value !== "object") return;
	const rows = (value as { inline_keyboard?: unknown }).inline_keyboard;
	if (!Array.isArray(rows) || rows.length > 8) return;
	const out: InlineKeyboardMarkup["inline_keyboard"] = [];
	for (const row of rows) {
		if (!Array.isArray(row) || row.length > 8) return;
		const buttons: InlineKeyboardMarkup["inline_keyboard"][number] = [];
		for (const button of row) {
			if (button === null || typeof button !== "object") return;
			const text = (button as { text?: unknown }).text;
			const callbackData = (button as { callback_data?: unknown })
				.callback_data;
			const url = (button as { url?: unknown }).url;
			if (typeof text !== "string" || text.length === 0 || text.length > 64) {
				return;
			}
			if (typeof callbackData === "string" && typeof url === "string") return;
			if (typeof callbackData !== "string" && typeof url !== "string") return;
			if (typeof callbackData === "string" && callbackData.length > 256) return;
			if (
				typeof url === "string" &&
				!url.startsWith("http://") &&
				!url.startsWith("https://")
			) {
				return;
			}
			buttons.push({
				text,
				callback_data:
					typeof callbackData === "string" ? callbackData : undefined,
				url: typeof url === "string" ? url : undefined,
			});
		}
		out.push(buttons);
	}
	return { inline_keyboard: out };
}

// openBoundV3 validates the identity signature and returns the AAD string.
// Every field of the binding is required: without them neither the AEAD nor
// the signature can prove where the ciphertext belongs.
async function openBoundV3(
	payload: EncryptedPayloadV3,
	msg: EncryptedContentSource,
): Promise<string> {
	const { senderKey, identityKey, identitySig } = payload;
	const { chatId, id, fromId } = msg;
	if (
		senderKey === undefined ||
		identityKey === undefined ||
		identitySig === undefined ||
		chatId === undefined ||
		id === undefined ||
		fromId === undefined
	) {
		throw new Error("v3 message is missing its binding fields");
	}
	const aad = messageAAD({
		chatId,
		messageId: id,
		fromId,
		threadId: msg.threadId,
	});
	if (!(await verifySenderBinding(identityKey, aad, senderKey, identitySig))) {
		throw new SenderIdentitySignatureInvalidError();
	}
	// The identity is pinned only after the envelope actually opens and the
	// content decrypts: a forged, unreadable record must not claim the peer's
	// identity forever.
	return aad;
}

async function openAnyEnvelope(
	payload: EncryptedPayloadV3,
	userId: string,
	key: KeyPair,
): Promise<{ msgKey: Uint8Array; keyVersion: number }> {
	// Only this account's envelopes can be opened. Envelopes for other
	// participants are skipped without touching IndexedDB.
	const own = payload.envelopes.filter((envelope) => envelope.keyId === userId);
	const newestOwnVersion =
		own.length > 0
			? Math.max(...own.map((envelope) => envelope.keyVersion))
			: 0;
	const currentVersion = await getMyKeyVersion();
	const history = own.some((envelope) => envelope.keyVersion !== currentVersion)
		? await getKeyHistory()
		: [];
	for (const envelope of own) {
		const versioned =
			envelope.keyVersion === currentVersion
				? key
				: (history.find((entry) => entry.version === envelope.keyVersion)
						?.keyPair ?? null);
		// A stale local version marker can point at the wrong history entry.
		// Try the current key as well so a partially desynced device still
		// reads messages instead of losing them entirely.
		const candidates =
			versioned !== null && versioned.privateKey !== key.privateKey
				? [versioned, key]
				: [key];
		for (const recipientKey of candidates) {
			try {
				return {
					msgKey: await openMessageKeyV2(
						envelope,
						payload.senderKey,
						recipientKey.privateKey,
					),
					keyVersion: envelope.keyVersion,
				};
			} catch {
				// The envelope belongs to another version; try the next candidate.
			}
		}
	}
	if (newestOwnVersion > currentVersion) {
		void reportStaleEnvelopeVersion(newestOwnVersion);
	}
	throw new Error("no envelope for this key");
}

// EncryptedContentSource is the subset of a message needed to decrypt v3
// content. The binding fields are optional in the type because some callers
// hold partial records; a v3 payload missing any of them fails closed.
export interface EncryptedContentSource {
	text: string;
	encryptedPayload?: string;
	location?: { lat: number; lng: number };
	chatId?: string;
	id?: string;
	fromId?: string;
	threadId?: string;
	createdAt?: string;
}

export interface DecryptedContent {
	text: string;
	location?: { lat: number; lng: number };
	fileKeys: Record<string, FileKey>;
	fileMeta: Record<string, FileMeta>;
	replyMarkup?: InlineKeyboardMarkup;
	// authorId is set only for channel posts the admin envelopes opened.
	authorId?: string;
	// channelAuthorUnverified is set on an admin's view of an anonymous channel
	// post when the author envelope is missing or invalid.
	channelAuthorUnverified?: boolean;
	// Verified Ed25519 signing identity from the decrypted payload.
	identityKey?: string;
}

type DecryptContentResult =
	| { content: DecryptedContent }
	| { identityChange: IdentityChangeInfo }
	| {
			reason: "signature-invalid" | "old-key" | "channel-post-unverified";
			detail?: number;
	  }
	| null;

async function channelRetiredAt(
	scope: string,
	keyVersion: number,
): Promise<number | null> {
	const raw = await metaRepo.getFor(scope, `e2ee.keyRetiredAt.${keyVersion}`);
	return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

async function isChannelAdmin(
	chatId: string,
	userId: string,
): Promise<boolean> {
	try {
		const chat = await chatsRepo.getById(chatId);
		if (chat === undefined) return false;
		if (chat.ownerId === userId) return true;
		const member = chat.members.find((item) => item.id === userId);
		return member?.role === "owner" || member?.role === "admin";
	} catch {
		return false;
	}
}

// decryptMessageContentDetailed keeps an unconfirmed sender identity separate
// from a broken ciphertext. The content decrypts either way; only the TOFU pin
// decides whether the account may act on it, and that decision belongs to the
// user, not to a silent fallback.
async function decryptMessageContentDetailed(
	msg: EncryptedContentSource,
	userId: string,
	key: KeyPair,
): Promise<DecryptContentResult> {
	if (!msg.encryptedPayload) return null;

	// encryptedPayload carries the msgKey envelopes + content nonce.
	const payload = JSON.parse(msg.encryptedPayload) as EncryptedPayload;
	if (payload.v === 4) {
		return decryptChannelV4(payload, msg, userId, key);
	}
	if (payload.v !== 3) {
		throw new Error("unsupported encrypted payload version");
	}
	const aad = await openBoundV3(payload, msg);
	const { msgKey, keyVersion } = await openAnyEnvelope(payload, userId, key);
	const currentVersion = await getMyKeyVersion();
	if (keyVersion < currentVersion) {
		// Watermark: a message encrypted on a retired key is accepted only if
		// it was created before the rotation. A malicious server replaying an
		// old key for fresh traffic cannot downgrade encryption silently.
		const retiredAt = await channelRetiredAt(
			userId === "" ? "" : userId,
			keyVersion,
		);
		const created =
			msg.createdAt === undefined
				? Number.NaN
				: new Date(msg.createdAt).getTime();
		if (retiredAt !== null && !Number.isNaN(created) && created > retiredAt) {
			return { reason: "old-key", detail: keyVersion };
		}
	}

	let content: Awaited<ReturnType<typeof decryptContent>>;
	try {
		content = await decryptContent(
			{ v: 1, nonce: payload.nonce, ciphertext: msg.text },
			msgKey,
			aad,
		);
	} catch {
		return null;
	}

	if (typeof content.text !== "string") return null;
	if (msg.fromId !== undefined) {
		try {
			await pinSenderIdentity(
				msg.fromId,
				payload.identityKey,
				userId,
				payload.identityChain,
			);
		} catch (err) {
			if (err instanceof SenderIdentityChangedError) {
				return { identityChange: err.change };
			}
			return null;
		}
	}
	return {
		content: {
			text: content.text,
			location: sanitizeLocation(content.location),
			fileKeys: sanitizeFileKeys(content.fileKeys),
			fileMeta: sanitizeFileMeta(content.fileMeta),
			replyMarkup: sanitizeMarkup(content.replyMarkup),
			identityKey: payload.identityKey,
		},
	};
}

async function decryptChannelV4(
	payload: EncryptedPayloadV4,
	msg: EncryptedContentSource,
	userId: string,
	key: KeyPair,
): Promise<DecryptContentResult> {
	const { chatId, id } = msg;
	if (
		chatId === undefined ||
		id === undefined ||
		typeof payload.nonce !== "string" ||
		typeof payload.channelKeyVersion !== "number" ||
		typeof payload.channelSignKey !== "string" ||
		typeof payload.channelBoxKey !== "string" ||
		typeof payload.signature !== "string" ||
		!Array.isArray(payload.envelopes) ||
		!Array.isArray(payload.authorEnvelopes)
	) {
		throw new Error("v4 channel message is missing its binding fields");
	}
	const aad = channelAAD({ chatId, messageId: id, threadId: msg.threadId });
	const postBinding = channelPostBinding({
		aad,
		channelKeyVersion: payload.channelKeyVersion,
		channelSignKey: payload.channelSignKey,
		channelBoxKey: payload.channelBoxKey,
		nonce: payload.nonce,
		ciphertext: msg.text,
	});
	if (
		!(await verifyChannelPost(
			payload.channelSignKey,
			postBinding,
			payload.signature,
		))
	) {
		throw new Error("channel post signature is invalid");
	}
	const verifiedKey = await verifyChannelPostKey({
		chatId,
		version: payload.channelKeyVersion,
		signPublicKey: payload.channelSignKey,
		boxPublicKey: payload.channelBoxKey,
		viewerId: userId,
	});
	if (!verifiedKey) {
		return { reason: "channel-post-unverified" };
	}

	const openedKey = await openChannelMessageKey(payload.envelopes, userId, key);
	const currentVersion = await getMyKeyVersion();
	if (openedKey.keyVersion < currentVersion) {
		const retiredAt = await channelRetiredAt(userId, openedKey.keyVersion);
		const created =
			msg.createdAt === undefined
				? Number.NaN
				: new Date(msg.createdAt).getTime();
		if (retiredAt !== null && !Number.isNaN(created) && created > retiredAt) {
			return { reason: "old-key", detail: openedKey.keyVersion };
		}
	}
	const msgKey = openedKey.msgKey;
	let content: Awaited<ReturnType<typeof decryptContent>>;
	try {
		content = await decryptContent(
			{ v: 1, nonce: payload.nonce, ciphertext: msg.text },
			msgKey,
			aad,
		);
	} catch {
		return null;
	}
	if (typeof content.text !== "string") return null;

	let author: Awaited<ReturnType<typeof openChannelAuthor>> = null;
	let authorUnverified = false;
	const addressedToMe = payload.authorEnvelopes.some(
		(item) => item.keyId === userId,
	);
	if (addressedToMe || (await isChannelAdmin(chatId, userId))) {
		try {
			author = await openChannelAuthor(payload, userId, key, postBinding);
		} catch {
			author = null;
		}
		// An admin must be able to attribute every post: a missing or invalid
		// author envelope is shown as "author not confirmed" instead of a
		// normal anonymous post.
		if (author === null) authorUnverified = true;
	}
	if (author !== null) {
		try {
			await pinSenderIdentity(
				author.authorId,
				author.identityKey,
				userId,
				author.identityChain,
			);
		} catch (err) {
			if (err instanceof SenderIdentityChangedError) {
				return { identityChange: err.change };
			}
			return null;
		}
	}
	return {
		content: {
			text: content.text,
			location: sanitizeLocation(content.location),
			fileKeys: sanitizeFileKeys(content.fileKeys),
			fileMeta: sanitizeFileMeta(content.fileMeta),
			replyMarkup: sanitizeMarkup(content.replyMarkup),
			authorId: author?.authorId,
			channelAuthorUnverified: authorUnverified,
			identityKey: author?.identityKey,
		},
	};
}

// decryptMessageContent decrypts the full content (text, location, file keys)
// from the message's encrypted payload. Returns null if there is no payload or
// decryption fails; a peer identity change is reported separately to the UI.
export async function decryptMessageContent(
	msg: EncryptedContentSource,
	userId: string,
	key: KeyPair,
): Promise<DecryptedContent | null> {
	const result = await decryptMessageContentDetailed(msg, userId, key);
	return result !== null && "content" in result ? result.content : null;
}

// applyFileMeta restores the type of the files the server could not classify.
// An encrypted upload reaches the server as ciphertext, so its sniffed MIME
// type is "application/octet-stream"; the sender knows the real one and
// carries it inside the encrypted content.
function applyFileMeta(
	files: FileInfo[] | undefined,
	fileMeta: Record<string, FileMeta>,
): FileInfo[] | undefined {
	if (files === undefined || Object.keys(fileMeta).length === 0) {
		return files;
	}

	return files.map((file) => {
		// hasOwn, not ?.[hash]: a server-controlled hash such as "__proto__"
		// would otherwise resolve to Object.prototype and pass the
		// authentication filter in decryptMessage.
		const meta =
			file.hash !== undefined && Object.hasOwn(fileMeta, file.hash)
				? fileMeta[file.hash]
				: undefined;
		if (
			meta === undefined ||
			typeof meta.mimeType !== "string" ||
			typeof meta.name !== "string" ||
			typeof meta.size !== "number"
		) {
			return file;
		}

		return {
			...file,
			mimeType: meta.mimeType,
			originalName: meta.name === "" ? file.originalName : meta.name,
			size: meta.size,
			fileType: fileTypeForMime(meta.mimeType),
		};
	});
}

// recoverKeptFileKeys decrypts the previous revision of an edited message
// and returns its fileKeys/fileMeta so kept attachments stay decryptable
// after the edit. Returns empty maps when there is nothing to recover
// (plaintext message, missing key, or undecryptable content) — never throws,
// so the edit itself always proceeds with at least the new files' keys.
export async function recoverKeptFileKeys(
	msg: EncryptedContentSource & { encrypted?: boolean },
	userId: string,
	key: KeyPair | null,
): Promise<{
	fileKeys: Record<string, FileKey>;
	fileMeta: Record<string, FileMeta>;
}> {
	const empty = { fileKeys: {}, fileMeta: {} };
	if (msg.encrypted !== true || key === null) return empty;

	try {
		const content = await decryptMessageContent(msg, userId, key);
		if (content === null) return empty;
		return { fileKeys: content.fileKeys, fileMeta: content.fileMeta };
	} catch {
		return empty;
	}
}

// decryptMessage returns a copy of the message with the plaintext text,
// location, and reply preview resolved. Legacy (non-encrypted) messages pass
// through untouched; undecryptable ones get a placeholder.
export type EncryptedMessageLike = Omit<Message, "status"> & {
	status?: string;
	threadId?: string;
	_updatedAt?: string;
};

function toMessage(m: EncryptedMessageLike): Message {
	return {
		id: m.id,
		chatId: m.chatId,
		threadId: m.threadId,
		fromId: m.fromId,
		fromNick: m.fromNick,
		text: m.text,
		encrypted: m.encrypted,
		encryptedPayload: m.encryptedPayload,
		createdAt: m.createdAt,
		editedAt: m.editedAt,
		replyTo: m.replyTo,
		replyMarkup: m.replyMarkup,
		files: m.files,
		location: m.location,
		deliveryStatus: m.deliveryStatus,
		readBy: m.readBy,
		viewCount: m.viewCount,
	};
}

function applyReasonResult(
	out: Message,
	result: {
		reason: "signature-invalid" | "old-key" | "channel-post-unverified";
	},
	message: EncryptedMessageLike,
): void {
	out.undecryptable = true;
	out.undecryptableReason = result.reason;
	if (result.reason === "signature-invalid") {
		console.warn("message signature invalid", message.chatId, message.id);
		out.text = getTranslator().translate("message.signatureInvalid");
	} else if (result.reason === "old-key") {
		out.text = getTranslator().translate("message.oldKey");
	} else {
		out.text = getTranslator().translate("message.channelPostUnverified");
	}
}

function applyDecryptError(
	out: Message,
	err: unknown,
	message: EncryptedMessageLike,
): void {
	out.undecryptable = true;
	if (err instanceof SenderIdentitySignatureInvalidError) {
		console.warn("message signature invalid", message.chatId, message.id);
		out.undecryptableReason = "signature-invalid";
		out.text = getTranslator().translate("message.signatureInvalid");
	} else {
		out.text = getTranslator().translate(UNDECRYPTABLE_I18N_KEY);
	}
}

export async function decryptMessage(
	message: EncryptedMessageLike,
	userId: string,
	key: KeyPair | null,
): Promise<Message> {
	if (!message.encrypted) return toMessage(message);

	const out = toMessage(message);
	const serverFiles = message.files;
	// Server-controlled fields on an encrypted message are not authenticated
	// until the content is decrypted.
	out.files = undefined;
	out.location = undefined;
	out.replyMarkup = undefined;
	if (message.replyTo !== undefined) {
		out.replyTo = { ...message.replyTo, files: undefined, location: undefined };
	}

	if (
		message.encryptedPayload === undefined ||
		message.encryptedPayload === ""
	) {
		// Fail closed: a record marked encrypted without an envelope is
		// server-controlled and must never be rendered as plaintext.
		out.text = getTranslator().translate(UNDECRYPTABLE_I18N_KEY);
		out.undecryptable = true;
		if (message.replyTo !== undefined) {
			out.replyTo = {
				...message.replyTo,
				text: "",
				files: undefined,
				location: undefined,
			};
		}
		return out;
	}

	if (key === null) {
		out.text = getTranslator().translate(UNDECRYPTABLE_I18N_KEY);
		out.undecryptable = true;
		if (message.replyTo !== undefined) {
			out.replyTo = {
				...message.replyTo,
				text: getTranslator().translate(UNDECRYPTABLE_I18N_KEY),
				files: undefined,
				location: undefined,
			};
		}

		return out;
	}

	try {
		// Try the new content format first (v2 with location + file keys).
		const result = await decryptMessageContentDetailed(message, userId, key);
		if (result !== null && "content" in result) {
			const content = result.content;
			out.text = content.text;
			out.location = content.location;
			out.replyMarkup = content.replyMarkup;
			out.fileKeys = content.fileKeys;
			if (content.identityKey !== undefined)
				out.senderIdentityKey = content.identityKey;
			if (content.authorId !== undefined) {
				out.channelAuthorId = content.authorId;
			}
			if (content.channelAuthorUnverified === true) {
				out.channelAuthorUnverified = true;
			}
			const authenticatedFiles = (serverFiles ?? []).filter(
				(file) =>
					file.hash !== undefined &&
					Object.hasOwn(content.fileMeta ?? {}, file.hash),
			);
			out.files = applyFileMeta(
				authenticatedFiles.length > 0 ? authenticatedFiles : undefined,
				content.fileMeta ?? {},
			);
		} else if (result !== null && "identityChange" in result) {
			const change = result.identityChange;
			out.undecryptable = true;
			if (change.own) {
				out.undecryptableReason = "own-identity-changed";
				out.text = getTranslator().translate("message.ownIdentityChanged");
			} else {
				out.undecryptableReason = "identity-changed";
				out.text = getTranslator().translate("message.identityPending");
				out.identityChange = change;
			}
		} else if (result !== null && "reason" in result) {
			applyReasonResult(out, result, message);
		} else {
			out.text = getTranslator().translate(UNDECRYPTABLE_I18N_KEY);
			out.undecryptable = true;
		}
	} catch (err) {
		applyDecryptError(out, err, message);
	}

	if (message.replyTo !== undefined) {
		let parentText = "";
		try {
			const parent =
				(await messagesRepo.getByIdAny(
					message.replyTo.messageId,
					message.chatId,
				)) ??
				(await threadMessagesRepo.getByIdAny(
					message.replyTo.messageId,
					message.chatId,
				));

			if (parent !== undefined) {
				if (parent.encrypted) {
					const content = await decryptMessageContent(parent, userId, key);
					parentText =
						content === null
							? getTranslator().translate(UNDECRYPTABLE_I18N_KEY)
							: content.text;
				} else {
					parentText = parent.text;
				}
			}
		} catch {
			parentText = getTranslator().translate(UNDECRYPTABLE_I18N_KEY);
		}

		out.replyTo = {
			...message.replyTo,
			text: parentText,
			files: undefined,
			location: undefined,
		};
	}

	return out;
}

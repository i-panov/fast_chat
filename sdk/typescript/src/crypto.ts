import sodium from "libsodium-wrappers";

export interface EncryptionKeyPair {
	publicKey: string;
	privateKey: string;
}

interface Envelope {
	keyId: string;
	keyVersion: number;
	box: string;
	nonce: string;
}

interface EncryptedPayload {
	v: 3;
	nonce: string;
	senderKey: string;
	identityKey: string;
	identitySig: string;
	envelopes: Envelope[];
}

export interface ChannelPostEnvelope {
	keyId: string;
	keyVersion: number;
	box: string;
}

interface ChannelEncryptedPayload {
	v: 4;
	nonce: string;
	channelKeyVersion: number;
	channelSignKey: string;
	channelBoxKey: string;
	signature: string;
	envelopes: ChannelPostEnvelope[];
	authorEnvelopes: ChannelPostEnvelope[];
}

export interface ChannelKey {
	signPublicKey: string;
	signPrivateKey: string;
	boxPublicKey: string;
	boxPrivateKey: string;
}

export interface ChannelKeyRecord {
	chatId?: string;
	version: number;
	signPublicKey: string;
	boxPublicKey: string;
	envelopes?: ChannelPostEnvelope[];
	publisherKey?: string;
	publisherIdentityKey?: string;
	publisherIdentitySig?: string;
}

export class SenderIdentityChangedError extends Error {
	constructor(message = "sender identity key changed") {
		super(message);
		this.name = "SenderIdentityChangedError";
	}
}

function keysEqual(left: string, right: string): boolean {
	try {
		const a = decodeBase64(left);
		const b = decodeBase64(right);
		if (a.length !== b.length) return false;
		let diff = 0;
		for (let i = 0; i < a.length; i += 1) {
			diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
		}
		return diff === 0;
	} catch {
		return left === right;
	}
}

export function channelAAD(
	chatId: string,
	messageId: string,
	threadId?: string,
): string {
	return [chatId, messageId, "channel", threadId ?? ""].join("|");
}

export function channelPostBinding(
	aad: string,
	version: number,
	signPublicKey: string,
	boxPublicKey: string,
	nonce: string,
	ciphertext: string,
): string {
	return [
		aad,
		"channel-post",
		String(version),
		signPublicKey,
		boxPublicKey,
		nonce,
		ciphertext,
	].join("|");
}

export function channelKeyBinding(
	chatId: string,
	version: number,
	signPublicKey: string,
	boxPublicKey: string,
): string {
	return [
		"channel-key",
		chatId,
		String(version),
		signPublicKey,
		boxPublicKey,
	].join(":");
}

// signAccountKeyBinding signs the canonical (padded standard base64) account
// encryption key with the account identity key. The server and shared clients
// verify "account-key:<version>|<publicKey>".
export async function signAccountKeyBinding(
	identityKey: EncryptionKeyPair,
	publicKey: string,
	version: number,
): Promise<string> {
	await sodium.ready;
	const canonical = sodium.to_base64(
		decodeBase64(publicKey),
		sodium.base64_variants.ORIGINAL,
	);
	const message = `account-key:${Math.max(1, Math.trunc(version))}|${canonical}`;
	return sodium.to_base64(
		sodium.crypto_sign_detached(
			new TextEncoder().encode(message),
			signingSecretKey(identityKey.privateKey),
		),
	);
}

export async function generateChannelKey(): Promise<ChannelKey> {
	await sodium.ready;
	const seed = sodium.randombytes_buf(32);
	const sign = seedKeypair(seed);
	const box = sodium.crypto_box_keypair();
	return {
		signPublicKey: sodium.to_base64(sign.publicKey),
		signPrivateKey: sodium.to_base64(seed),
		boxPublicKey: sodium.to_base64(box.publicKey),
		boxPrivateKey: sodium.to_base64(box.privateKey),
	};
}

export async function sealChannelKey(
	channelKey: ChannelKey,
	devices: DeviceKey[],
): Promise<ChannelPostEnvelope[]> {
	await sodium.ready;
	const secret = new TextEncoder().encode(
		JSON.stringify({
			signPrivateKey: channelKey.signPrivateKey,
			boxPrivateKey: channelKey.boxPrivateKey,
			signPublicKey: channelKey.signPublicKey,
			boxPublicKey: channelKey.boxPublicKey,
		}),
	);
	return devices.map((device) => ({
		keyId: device.id,
		keyVersion: device.keyVersion ?? 1,
		box: sodium.to_base64(
			sodium.crypto_box_seal(secret, decodeBase64(device.publicKey)),
		),
	}));
}

export async function channelKeyBindingSignature(
	identityKey: EncryptionKeyPair,
	binding: string,
	publisherKey: string,
): Promise<string> {
	await sodium.ready;
	return sodium.to_base64(
		sodium.crypto_sign_detached(
			new TextEncoder().encode(`${binding}|${publisherKey}`),
			signingSecretKey(identityKey.privateKey),
		),
	);
}

export async function verifyChannelKeyRecord(
	record: ChannelKeyRecord,
	options?: { pinnedPublisherIdentityKey?: string },
): Promise<void> {
	await sodium.ready;
	if (
		record.publisherKey === undefined ||
		record.publisherIdentityKey === undefined ||
		record.publisherIdentitySig === undefined
	) {
		throw new Error("channel key is missing its publisher binding");
	}
	if (
		options?.pinnedPublisherIdentityKey !== undefined &&
		!keysEqual(
			record.publisherIdentityKey,
			options.pinnedPublisherIdentityKey,
		)
	) {
		throw new SenderIdentityChangedError(
			"channel key publisher identity key changed",
		);
	}
	const binding = channelKeyBinding(
		record.chatId ?? "",
		record.version,
		record.signPublicKey,
		record.boxPublicKey,
	);
	const valid = sodium.crypto_sign_verify_detached(
		decodeBase64(record.publisherIdentitySig),
		new TextEncoder().encode(`${binding}|${record.publisherKey}`),
		decodeBase64(record.publisherIdentityKey),
	);
	if (!valid) throw new Error("channel key publisher signature is invalid");
}

export async function openChannelKey(
	record: ChannelKeyRecord,
	keyId: string,
	encryptionKey: EncryptionKeyPair,
	options?: { pinnedPublisherIdentityKey?: string },
): Promise<ChannelKey> {
	await verifyChannelKeyRecord(record, options);
	for (const envelope of record.envelopes ?? []) {
		if (envelope.keyId !== keyId) continue;
		try {
			const plain = sodium.crypto_box_seal_open(
				decodeBase64(envelope.box),
				decodeBase64(encryptionKey.publicKey),
				decodeBase64(encryptionKey.privateKey),
			);
			const secret = JSON.parse(new TextDecoder().decode(plain)) as Partial<ChannelKey>;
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
				signPublicKey: record.signPublicKey,
				signPrivateKey: secret.signPrivateKey,
				boxPublicKey: record.boxPublicKey,
				boxPrivateKey: secret.boxPrivateKey,
			};
		} catch {
			// Try the next envelope.
		}
	}
	throw new Error("channel key has no readable envelope for this bot");
}

export async function signChannelPost(
	channelKey: ChannelKey,
	binding: string,
): Promise<string> {
	await sodium.ready;
	return sodium.to_base64(
		sodium.crypto_sign_detached(
			new TextEncoder().encode(binding),
			signingSecretKey(channelKey.signPrivateKey),
		),
	);
}

export async function verifyChannelPost(
	signPublicKey: string,
	binding: string,
	signature: string,
): Promise<void> {
	await sodium.ready;
	const valid = sodium.crypto_sign_verify_detached(
		decodeBase64(signature),
		new TextEncoder().encode(binding),
		decodeBase64(signPublicKey),
	);
	if (!valid) throw new Error("channel post signature is invalid");
}

export async function encryptChannelContent(
	content: BotContent,
	devices: DeviceKey[],
	options: {
		channelKey: ChannelKey;
		channelKeyVersion: number;
		authorId: string;
		identityKey: EncryptionKeyPair;
		authorDevices: DeviceKey[];
		binding: MessageBinding;
	},
): Promise<{ text: string; payload: string }> {
	await sodium.ready;
	if (devices.length === 0) throw new Error("no channel subscriber device keys");
	if (options.authorDevices.length === 0) throw new Error("no channel admin device keys");
	const msgKey = sodium.randombytes_buf(
		sodium.crypto_aead_xchacha20poly1305_ietf_KEYBYTES,
	);
	const nonce = sodium.randombytes_buf(
		sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES,
	);
	const aad = channelAAD(
		options.binding.chatId,
		options.binding.messageId,
		options.binding.threadId,
	);
	const plain = new TextEncoder().encode(JSON.stringify(content));
	const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
		plain,
		new TextEncoder().encode(aad),
		null,
		nonce,
		msgKey,
	);
	const nonceB64 = sodium.to_base64(nonce);
	const ciphertextB64 = sodium.to_base64(ciphertext);
	const envelopes: ChannelPostEnvelope[] = devices.map((device) => ({
		keyId: device.id,
		keyVersion: device.keyVersion ?? 1,
		box: sodium.to_base64(
			sodium.crypto_box_seal(msgKey, decodeBase64(device.publicKey)),
		),
	}));
	const binding = channelPostBinding(
		aad,
		options.channelKeyVersion,
		options.channelKey.signPublicKey,
		options.channelKey.boxPublicKey,
		nonceB64,
		ciphertextB64,
	);
	const authorSig = sodium.to_base64(
		sodium.crypto_sign_detached(
			new TextEncoder().encode(`${binding}|${options.authorId}`),
			signingSecretKey(options.identityKey.privateKey),
		),
	);
	const authorRecord = new TextEncoder().encode(
		JSON.stringify({
			authorId: options.authorId,
			identityKey: options.identityKey.publicKey,
			identitySig: authorSig,
		}),
	);
	const authorEnvelopes: ChannelPostEnvelope[] = options.authorDevices.map(
		(device) => ({
			keyId: device.id,
			keyVersion: device.keyVersion ?? 1,
			box: sodium.to_base64(
				sodium.crypto_box_seal(
					authorRecord,
					decodeBase64(device.publicKey),
				),
			),
		}),
	);
	const signature = await signChannelPost(options.channelKey, binding);
	const payload: ChannelEncryptedPayload = {
		v: 4,
		nonce: nonceB64,
		channelKeyVersion: options.channelKeyVersion,
		channelSignKey: options.channelKey.signPublicKey,
		channelBoxKey: options.channelKey.boxPublicKey,
		signature,
		envelopes,
		authorEnvelopes,
	};
	return { text: ciphertextB64, payload: JSON.stringify(payload) };
}

export async function decryptChannelContent(
	text: string,
	payloadJSON: string,
	keyId: string,
	key: EncryptionKeyPair,
	binding: MessageBinding,
	options?: {
		pinnedSignPublicKey?: string;
		pinnedBoxPublicKey?: string;
	},
): Promise<BotContent> {
	await sodium.ready;
	const payload = JSON.parse(payloadJSON) as ChannelEncryptedPayload;
	if (payload.v !== 4) throw new Error("unsupported encrypted payload version");
	if (
		options?.pinnedSignPublicKey !== undefined &&
		!keysEqual(payload.channelSignKey, options.pinnedSignPublicKey)
	) {
		throw new Error("channel post sign key does not match the pinned key");
	}
	if (
		options?.pinnedBoxPublicKey !== undefined &&
		!keysEqual(payload.channelBoxKey, options.pinnedBoxPublicKey)
	) {
		throw new Error("channel post box key does not match the pinned key");
	}
	const aad = channelAAD(binding.chatId, binding.messageId, binding.threadId);
	const bindingText = channelPostBinding(
		aad,
		payload.channelKeyVersion,
		payload.channelSignKey,
		payload.channelBoxKey,
		payload.nonce,
		text,
	);
	await verifyChannelPost(payload.channelSignKey, bindingText, payload.signature);
	for (const envelope of payload.envelopes) {
		if (envelope.keyId !== keyId) continue;
		try {
			const messageKey = sodium.crypto_box_seal_open(
				decodeBase64(envelope.box),
				decodeBase64(key.publicKey),
				decodeBase64(key.privateKey),
			);
			const plain = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
				null,
				decodeBase64(text),
				new TextEncoder().encode(aad),
				decodeBase64(payload.nonce),
				messageKey,
			);
			return JSON.parse(new TextDecoder().decode(plain)) as BotContent;
		} catch {
			// Try the next envelope.
		}
	}
	throw new Error("no channel envelope for this key");
}

export interface MessageBinding {
	chatId: string;
	messageId: string;
	fromId: string;
	threadId?: string;
}

export function messageAAD(binding: MessageBinding): string {
	return [
		binding.chatId,
		binding.messageId,
		binding.fromId,
		binding.threadId ?? "",
	].join("|");
}

interface DeviceKey {
	id: string;
	publicKey: string;
	keyVersion?: number;
}

export interface FileKey {
	nonce: string;
	key: string;
}

export interface FileMeta {
	mimeType: string;
	name: string;
	size: number;
}

export interface ReplyButton {
	text: string;
	callbackData?: string;
	url?: string;
}

export type ReplyMarkup = ReplyButton[][];

function stripBase64Padding(value: string): string {
	// A loop instead of /=+$/: the regex engine can be made to backtrack on
	// attacker-controlled strings with many trailing '=' (CodeQL
	// js/polynomial-redos); this is strictly linear.
	let end = value.length;
	while (end > 0 && value.charCodeAt(end - 1) === 61) end -= 1;
	return value.slice(0, end);
}

function decodeBase64(value: string): Uint8Array {
	const normalized = stripBase64Padding(
		value.replace(/-/g, "+").replace(/_/g, "/"),
	);
	const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
	const binary = atob(padded);
	return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

// Signing private keys travel as a 32-byte seed so Python/PyNaCl can read
// them too (libsodium's native secret key is 64 bytes).
function seedKeypair(seed: Uint8Array): {
	publicKey: Uint8Array;
	privateKey: Uint8Array;
} {
	// libsodium-wrappers ships the function but its typings omit it.
	const fn = (
		sodium as unknown as {
			crypto_sign_seed_keypair(seed: Uint8Array): {
				publicKey: Uint8Array;
				privateKey: Uint8Array;
			};
		}
	).crypto_sign_seed_keypair;
	return fn(seed);
}

function signingSecretKey(privateKey: string): Uint8Array {
	const raw = decodeBase64(privateKey);
	if (raw.length === 64) return raw;
	return seedKeypair(raw).privateKey;
}

export async function generateSigningKeyPair(): Promise<EncryptionKeyPair> {
	await sodium.ready;
	const seed = sodium.randombytes_buf(32);
	const pair = seedKeypair(seed);
	return {
		publicKey: sodium.to_base64(pair.publicKey),
		privateKey: sodium.to_base64(seed),
	};
}

export async function generateEncryptionKeyPair(): Promise<EncryptionKeyPair> {
	await sodium.ready;
	const pair = sodium.crypto_box_keypair();
	return {
		publicKey: sodium.to_base64(pair.publicKey),
		privateKey: sodium.to_base64(pair.privateKey),
	};
}

export interface BotContent {
	text: string;
	replyMarkup?: unknown;
	location?: { lat: number; lng: number };
	fileKeys?: Record<string, FileKey>;
	fileMeta?: Record<string, FileMeta>;
}

export async function decryptBotMessage(
	text: string,
	payloadJSON: string,
	botID: string,
	key: EncryptionKeyPair,
	binding: MessageBinding,
	options?: {
		pinnedIdentityKey?: string;
		pinnedSenderKey?: string;
	},
): Promise<BotContent> {
	await sodium.ready;
	const payload = JSON.parse(payloadJSON) as EncryptedPayload;
	if (payload.v !== 3) {
		throw new Error("unsupported encrypted payload version");
	}
	if (
		typeof payload.senderKey !== "string" ||
		typeof payload.identityKey !== "string" ||
		typeof payload.identitySig !== "string"
	) {
		throw new Error("sender identity signature is invalid");
	}
	if (
		options?.pinnedIdentityKey !== undefined &&
		!keysEqual(payload.identityKey, options.pinnedIdentityKey)
	) {
		throw new SenderIdentityChangedError();
	}
	if (
		options?.pinnedSenderKey !== undefined &&
		!keysEqual(payload.senderKey, options.pinnedSenderKey)
	) {
		throw new SenderIdentityChangedError("sender encryption key changed");
	}

	const aadText = messageAAD(binding);
	const signed = new TextEncoder().encode(`${aadText}|${payload.senderKey}`);
	const valid = sodium.crypto_sign_verify_detached(
		decodeBase64(payload.identitySig),
		signed,
		decodeBase64(payload.identityKey),
	);
	if (!valid) throw new Error("sender identity signature is invalid");

	for (const envelope of payload.envelopes) {
		if (envelope.keyId !== botID) continue;
		try {
			const msgKey = sodium.crypto_box_open_easy(
				decodeBase64(envelope.box),
				decodeBase64(envelope.nonce),
				decodeBase64(payload.senderKey),
				decodeBase64(key.privateKey),
			);
			const plain = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
				null,
				decodeBase64(text),
				new TextEncoder().encode(aadText),
				decodeBase64(payload.nonce),
				msgKey,
			);
			return JSON.parse(new TextDecoder().decode(plain)) as BotContent;
		} catch {
			// Try the next envelope.
		}
	}
	throw new Error("no bot envelope");
}

export async function encryptBotReply(
	text: string,
	devices: DeviceKey[],
	markup: ReplyMarkup | undefined,
	extra: {
		location?: { lat: number; lng: number };
		fileKeys?: Record<string, FileKey>;
		fileMeta?: Record<string, FileMeta>;
	} | undefined,
	options: {
		binding: MessageBinding;
		encryptionKey: EncryptionKeyPair;
		identityKey: EncryptionKeyPair;
	},
): Promise<{ text: string; payload: string }> {
	await sodium.ready;
	if (devices.length === 0) throw new Error("no user device keys");
	const msgKey = sodium.randombytes_buf(
		sodium.crypto_aead_xchacha20poly1305_ietf_KEYBYTES,
	);
	const nonce = sodium.randombytes_buf(
		sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES,
	);
	const content: Record<string, unknown> = { text };
	if (extra?.location !== undefined) content.location = extra.location;
	if (extra?.fileKeys !== undefined) content.fileKeys = extra.fileKeys;
	if (extra?.fileMeta !== undefined) content.fileMeta = extra.fileMeta;
	if (markup !== undefined) {
		content.replyMarkup = {
			inline_keyboard: markup.map((row) =>
				row.map((button) => ({
					text: button.text,
					callback_data: button.callbackData,
					url: button.url,
				})),
			),
		};
	}
	const aadText = messageAAD(options.binding);
	const plain = new TextEncoder().encode(JSON.stringify(content));
	const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
		plain,
		new TextEncoder().encode(aadText),
		null,
		nonce,
		msgKey,
	);
	const envelopes = devices.map((device) => {
		const envelopeNonce = sodium.randombytes_buf(24);
		return {
			keyId: device.id,
			keyVersion: device.keyVersion ?? 1,
			box: sodium.to_base64(
				sodium.crypto_box_easy(
					msgKey,
					envelopeNonce,
					decodeBase64(device.publicKey),
					decodeBase64(options.encryptionKey.privateKey),
				),
			),
			nonce: sodium.to_base64(envelopeNonce),
		};
	});
	const signature = sodium.crypto_sign_detached(
		new TextEncoder().encode(`${aadText}|${options.encryptionKey.publicKey}`),
		signingSecretKey(options.identityKey.privateKey),
	);
	const payload: EncryptedPayload = {
		v: 3,
		nonce: sodium.to_base64(nonce),
		senderKey: options.encryptionKey.publicKey,
		identityKey: options.identityKey.publicKey,
		identitySig: sodium.to_base64(signature),
		envelopes,
	};
	return { text: sodium.to_base64(ciphertext), payload: JSON.stringify(payload) };
}

export interface CallbackBinding {
	chatId: string;
	messageId: string;
}

export interface CallbackCryptoOptions {
	identityKey?: EncryptionKeyPair;
	binding?: CallbackBinding;
	/** Allow the legacy unauthenticated seal format (default: true here; BotClient disables it). */
	allowLegacy?: boolean;
}

const CALLBACK_V2_PREFIX = "fcbenc:v2:";
const CALLBACK_V2_DOMAIN = "fastchat-callback-v2|";
const CALLBACK_MAX_LENGTH = 256;

function callbackKeyFromIdentity(seedPrivateKey: string): Uint8Array {
	const raw = decodeBase64(seedPrivateKey);
	const seed = raw.length >= 32 ? raw.subarray(0, 32) : raw;
	const input = new Uint8Array(
		CALLBACK_V2_DOMAIN.length + seed.length,
	);
	input.set(new TextEncoder().encode(CALLBACK_V2_DOMAIN), 0);
	input.set(seed, CALLBACK_V2_DOMAIN.length);
	return sodium.crypto_generichash(32, input, null);
}

function callbackAAD(binding: CallbackBinding): Uint8Array {
	return new TextEncoder().encode(
		[CALLBACK_V2_DOMAIN.slice(0, -1), binding.chatId, binding.messageId].join(
			"|",
		),
	);
}

function assertCallbackLength(value: string): string {
	if (value.length > CALLBACK_MAX_LENGTH) {
		throw new RangeError("encrypted callback data is too long (max 256 chars)");
	}
	return value;
}

export async function encryptCallbackData(
	data: string,
	botPublicKey: string,
	options?: { identityKey?: EncryptionKeyPair; binding?: CallbackBinding },
): Promise<string> {
	await sodium.ready;
	if (options !== undefined) {
		if (options.identityKey === undefined || options.binding === undefined) {
			throw new Error(
				"authenticated callback data requires both identityKey and binding",
			);
		}
		const nonce = sodium.randombytes_buf(
			sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES,
		);
		const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
			new TextEncoder().encode(data),
			callbackAAD(options.binding),
			null,
			nonce,
			callbackKeyFromIdentity(options.identityKey.privateKey),
		);
		const combined = new Uint8Array(nonce.length + ciphertext.length);
		combined.set(nonce, 0);
		combined.set(ciphertext, nonce.length);
		return assertCallbackLength(
			`${CALLBACK_V2_PREFIX}${sodium.to_base64(combined)}`,
		);
	}
	// Legacy unauthenticated format: kept for callers that only have the bot
	// public key. BotClient never uses it in E2EE mode.
	const sealed = sodium.crypto_box_seal(
		new TextEncoder().encode(data),
		decodeBase64(botPublicKey),
	);
	return assertCallbackLength(`fcbenc:${sodium.to_base64(sealed)}`);
}

export async function decryptCallbackData(
	data: string,
	key: EncryptionKeyPair,
	options?: CallbackCryptoOptions,
): Promise<string> {
	if (data.startsWith(CALLBACK_V2_PREFIX)) {
		await sodium.ready;
		const identityKey = options?.identityKey;
		const binding = options?.binding;
		if (identityKey === undefined || binding === undefined) {
			throw new Error(
				"decrypting authenticated callback data requires identityKey and binding",
			);
		}
		const combined = decodeBase64(data.slice(CALLBACK_V2_PREFIX.length));
		const nonceLength = sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;
		if (combined.length <= nonceLength) {
			throw new Error("invalid authenticated callback data");
		}
		const nonce = combined.subarray(0, nonceLength);
		const ciphertext = combined.subarray(nonceLength);
		const plain = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
			null,
			ciphertext,
			callbackAAD(binding),
			nonce,
			callbackKeyFromIdentity(identityKey.privateKey),
		);
		return new TextDecoder().decode(plain);
	}
	if (!data.startsWith("fcbenc:")) return data;
	if (options?.allowLegacy === false) {
		throw new Error("legacy unauthenticated callback data is not accepted");
	}
	await sodium.ready;
	const plain = sodium.crypto_box_seal_open(
		decodeBase64(data.slice("fcbenc:".length)),
		decodeBase64(key.publicKey),
		decodeBase64(key.privateKey),
	);
	return new TextDecoder().decode(plain);
}

export type ByteSource =
	| AsyncIterable<Uint8Array>
	| Iterable<Uint8Array>;

/** Exact ciphertext size produced by encryptFileChunks for this plaintext size. */
export function chunkedCiphertextSize(plaintextSize: number): number {
	if (!Number.isSafeInteger(plaintextSize) || plaintextSize < 0) {
		throw new RangeError(
			"plaintextSize must be a non-negative safe integer",
		);
	}
	const chunks = Math.floor(plaintextSize / FILE_CHUNK_SIZE) + 1;
	return FILE_MAGIC.length + plaintextSize + chunks * (4 + FILE_TAG_BYTES);
}

function encryptRecordForIndex(
	chunk: Uint8Array,
	index: number,
	key: Uint8Array,
	nonce: Uint8Array,
): Uint8Array {
	const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
		chunk,
		fileChunkAAD(index),
		null,
		fileChunkNonce(nonce, index),
		key,
	);
	return encodeFileRecord(ciphertext);
}

/**
 * Stream-encrypt plaintext chunks using the chunked E2EE file format.
 * Holds at most one FILE_CHUNK_SIZE plaintext chunk in memory.
 */
export async function* encryptFileChunks(
	source: ByteSource,
	fileKey: FileKey,
): AsyncGenerator<Uint8Array> {
	await sodium.ready;
	const key = decodeBase64(fileKey.key);
	const nonce = decodeBase64(fileKey.nonce);
	yield FILE_MAGIC.slice();
	let pending = new Uint8Array(FILE_CHUNK_SIZE);
	let pendingLength = 0;
	let index = 0;
	for await (const value of source) {
		const chunk =
			value instanceof Uint8Array ? value : new Uint8Array(value);
		if (chunk.length === 0) continue;
		let offset = 0;
		while (offset < chunk.length) {
			const take = Math.min(
				FILE_CHUNK_SIZE - pendingLength,
				chunk.length - offset,
			);
			pending.set(chunk.subarray(offset, offset + take), pendingLength);
			pendingLength += take;
			offset += take;
			if (pendingLength === FILE_CHUNK_SIZE) {
				yield encryptRecordForIndex(pending, index, key, nonce);
				index++;
				pending = new Uint8Array(FILE_CHUNK_SIZE);
				pendingLength = 0;
			}
		}
	}
	if (pendingLength > 0) {
		yield encryptRecordForIndex(
			pending.subarray(0, pendingLength),
			index,
			key,
			nonce,
		);
	} else {
		// Empty input or an exact multiple of FILE_CHUNK_SIZE gets a terminal
		// empty chunk so the plaintext length is unambiguous.
		yield encryptRecordForIndex(new Uint8Array(0), index, key, nonce);
	}
}

class AsyncByteReader {
	private readonly iterator: AsyncIterator<Uint8Array>;
	private parts: Uint8Array[] = [];
	private head = 0;
	private bufferedLength = 0;
	private done = false;

	constructor(source: ByteSource) {
		const iterable = (async function* () {
			for await (const value of source) {
				const chunk =
					value instanceof Uint8Array ? value : new Uint8Array(value);
				if (chunk.length > 0) yield chunk;
			}
		})();
		this.iterator = iterable[Symbol.asyncIterator]();
	}

	private async pull(): Promise<boolean> {
		while (!this.done) {
			const result = await this.iterator.next();
			if (result.done === true) {
				this.done = true;
				return false;
			}
			const chunk = result.value;
			if (chunk.length > 0) {
				this.parts.push(chunk);
				this.bufferedLength += chunk.length;
				return true;
			}
		}
		return false;
	}

	private async fillTo(target: number): Promise<void> {
		while (this.bufferedLength < target) {
			if (!(await this.pull())) return;
		}
	}

	private take(count: number): Uint8Array {
		const out = new Uint8Array(count);
		let written = 0;
		while (written < count) {
			const part = this.parts[this.head];
			if (part === undefined) {
				throw new Error("internal stream buffer underflow");
			}
			const need = count - written;
			if (part.length <= need) {
				out.set(part, written);
				written += part.length;
				this.head += 1;
			} else {
				out.set(part.subarray(0, need), written);
				written += need;
				this.parts[this.head] = part.subarray(need);
			}
		}
		if (this.head === this.parts.length) {
			this.parts = [];
			this.head = 0;
		} else if (this.head > 1024 && this.head * 2 > this.parts.length) {
			// Compact consumed chunks without shift() on every take (which
			// would be quadratic for streams split into small chunks).
			this.parts = this.parts.slice(this.head);
			this.head = 0;
		}
		this.bufferedLength -= count;
		return out;
	}

	async readUpTo(size: number): Promise<Uint8Array> {
		await this.fillTo(size);
		return this.take(Math.min(size, this.bufferedLength));
	}

	async hasMore(): Promise<boolean> {
		if (this.bufferedLength > 0) return true;
		return this.pull();
	}
}
export const MAX_LEGACY_FILE_BYTES = 64 * 1024 * 1024;

/**
 * Stream-decrypt a chunked E2EE file, accepting the legacy whole-file AEAD
 * format when the stream does not start with FCFILE01. Legacy files must be
 * buffered as a whole for AEAD verification, so their size is capped (64 MiB
 * by default) to keep a hostile server from exhausting memory.
 */
export async function* decryptFileChunks(
	source: ByteSource,
	fileKey: FileKey,
	options?: { maxLegacyBytes?: number },
): AsyncGenerator<Uint8Array> {
	await sodium.ready;
	const key = decodeBase64(fileKey.key);
	const nonce = decodeBase64(fileKey.nonce);
	const maxLegacyBytes =
		options?.maxLegacyBytes ?? MAX_LEGACY_FILE_BYTES;
	if (!Number.isSafeInteger(maxLegacyBytes) || maxLegacyBytes < 0) {
		throw new RangeError(
			"maxLegacyBytes must be a non-negative safe integer",
		);
	}
	const reader = new AsyncByteReader(source);
	const magic = await reader.readUpTo(FILE_MAGIC.length);
	if (magic.length < FILE_MAGIC.length || !startsWithFileMagic(magic)) {
		const rest = await reader.readUpTo(
			Math.max(0, maxLegacyBytes - magic.length) + 1,
		);
		if (magic.length + rest.length > maxLegacyBytes) {
			throw new Error("legacy encrypted file is too large");
		}
		const combined = new Uint8Array(magic.length + rest.length);
		combined.set(magic, 0);
		combined.set(rest, magic.length);
		const plain = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
			null,
			combined,
			null,
			nonce,
			key,
		);
		if (plain.length > 0) yield plain;
		return;
	}
	let index = 0;
	while (true) {
		const header = await reader.readUpTo(4);
		if (header.length !== 4) {
			throw new Error("truncated encrypted file");
		}
		const len = new DataView(
			header.buffer,
			header.byteOffset,
			4,
		).getUint32(0, false);
		if (len < FILE_TAG_BYTES || len > MAX_CHUNK_CIPHERTEXT) {
			throw new Error("invalid encrypted chunk length");
		}
		const chunk = await reader.readUpTo(len);
		if (chunk.length !== len) {
			throw new Error("truncated encrypted file chunk");
		}
		const plain = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
			null,
			chunk,
			fileChunkAAD(index),
			fileChunkNonce(nonce, index),
			key,
		);
		if (plain.length > 0) yield plain;
		if (plain.length < FILE_CHUNK_SIZE) {
			if (await reader.hasMore()) {
				throw new Error("trailing data after encrypted file");
			}
			return;
		}
		index++;
	}
}

export async function generateFileKey(): Promise<FileKey> {
	await sodium.ready;
	return {
		nonce: sodium.to_base64(
			sodium.randombytes_buf(
				sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES,
			),
		),
		key: sodium.to_base64(
			sodium.randombytes_buf(
				sodium.crypto_aead_xchacha20poly1305_ietf_KEYBYTES,
			),
		),
	};
}

export async function hashBytes(data: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", data as unknown as BufferSource);
	return Array.from(new Uint8Array(digest))
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

// Chunked E2EE file format, identical to packages/shared and the Python SDK:
//   FILE_MAGIC || [uint32 BE ciphertext_len][ciphertext]*
// See packages/shared/src/e2ee/file-crypto.ts for the full specification.
export const FILE_CHUNK_SIZE = 4 * 1024 * 1024;
export const FILE_MAGIC = new Uint8Array([
	0x46, 0x43, 0x46, 0x49, 0x4c, 0x45, 0x30, 0x31,
]); // "FCFILE01"
const FILE_TAG_BYTES = 16;
const MAX_CHUNK_CIPHERTEXT = FILE_CHUNK_SIZE + FILE_TAG_BYTES;

function startsWithFileMagic(data: Uint8Array): boolean {
	if (data.length < FILE_MAGIC.length) return false;
	for (let i = 0; i < FILE_MAGIC.length; i++) {
		if (data[i] !== FILE_MAGIC[i]) return false;
	}
	return true;
}

function fileChunkNonce(baseNonce: Uint8Array, index: number): Uint8Array {
	const nonce = new Uint8Array(baseNonce);
	const hi = Math.floor(index / 0x1_0000_0000) >>> 0;
	const lo = index >>> 0;
	const at = nonce.length - 8;
	for (let i = 0; i < 4; i++) {
		nonce[at + i] = (nonce[at + i] ?? 0) ^ ((hi >>> (24 - i * 8)) & 0xff);
		nonce[at + 4 + i] =
			(nonce[at + 4 + i] ?? 0) ^ ((lo >>> (24 - i * 8)) & 0xff);
	}
	return nonce;
}

function fileChunkAAD(index: number): Uint8Array {
	const aad = new Uint8Array(FILE_MAGIC.length + 8);
	aad.set(FILE_MAGIC, 0);
	const view = new DataView(aad.buffer, aad.byteOffset + FILE_MAGIC.length, 8);
	view.setBigUint64(0, BigInt(index), false);
	return aad;
}

function encodeFileRecord(ciphertext: Uint8Array): Uint8Array {
	const out = new Uint8Array(4 + ciphertext.length);
	new DataView(out.buffer, out.byteOffset, 4).setUint32(0, ciphertext.length, false);
	out.set(ciphertext, 4);
	return out;
}

export async function encryptFileBytes(
	data: Uint8Array,
	fileKey: FileKey,
): Promise<Uint8Array> {
	await sodium.ready;
	const key = decodeBase64(fileKey.key);
	const nonce = decodeBase64(fileKey.nonce);
	const parts: Uint8Array[] = [FILE_MAGIC];
	let index = 0;
	for (let offset = 0; offset < data.length; offset += FILE_CHUNK_SIZE) {
		const chunk = data.subarray(
			offset,
			Math.min(offset + FILE_CHUNK_SIZE, data.length),
		);
		const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
			chunk,
			fileChunkAAD(index),
			null,
			fileChunkNonce(nonce, index),
			key,
		);
		parts.push(encodeFileRecord(ciphertext));
		index++;
	}
	if (data.length === 0 || data.length % FILE_CHUNK_SIZE === 0) {
		const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
			new Uint8Array(0),
			fileChunkAAD(index),
			null,
			fileChunkNonce(nonce, index),
			key,
		);
		parts.push(encodeFileRecord(ciphertext));
	}
	const total = parts.reduce((sum, part) => sum + part.length, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

export async function decryptFileBytes(
	ciphertext: Uint8Array,
	fileKey: FileKey,
): Promise<Uint8Array> {
	await sodium.ready;
	const key = decodeBase64(fileKey.key);
	const nonce = decodeBase64(fileKey.nonce);
	if (!startsWithFileMagic(ciphertext)) {
		// Legacy whole-file AEAD format.
		return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
			null,
			ciphertext,
			null,
			nonce,
			key,
		);
	}
	const parts: Uint8Array[] = [];
	let offset = FILE_MAGIC.length;
	let index = 0;
	let total = 0;
	while (true) {
		if (offset + 4 > ciphertext.length) {
			throw new Error("truncated encrypted file");
		}
		const len = new DataView(
			ciphertext.buffer,
			ciphertext.byteOffset + offset,
			4,
		).getUint32(0, false);
		offset += 4;
		if (len < FILE_TAG_BYTES || len > MAX_CHUNK_CIPHERTEXT) {
			throw new Error("invalid encrypted chunk length");
		}
		if (offset + len > ciphertext.length) {
			throw new Error("truncated encrypted file chunk");
		}
		const chunk = ciphertext.subarray(offset, offset + len);
		offset += len;
		const plain = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
			null,
			chunk,
			fileChunkAAD(index),
			fileChunkNonce(nonce, index),
			key,
		);
		parts.push(plain);
		total += plain.length;
		if (plain.length < FILE_CHUNK_SIZE) {
			if (offset !== ciphertext.length) {
				throw new Error("trailing data after encrypted file");
			}
			break;
		}
		index++;
	}
	const out = new Uint8Array(total);
	let write = 0;
	for (const part of parts) {
		out.set(part, write);
		write += part.length;
	}
	return out;
}

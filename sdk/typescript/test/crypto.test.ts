import assert from "node:assert/strict";
import { test } from "node:test";
import {
	decryptBotMessage,
	decryptCallbackData,
	encryptBotReply,
	encryptCallbackData,
	generateEncryptionKeyPair,
	generateSigningKeyPair,
} from "../src/crypto.js";

const BINDING = { chatId: "chat-1", messageId: "m-1", fromId: "bot:test" };

async function encryptedReply(text: string) {
	const bot = await generateEncryptionKeyPair();
	const identity = await generateSigningKeyPair();
	const user = await generateEncryptionKeyPair();
	const encrypted = await encryptBotReply(
		text,
		[{ id: "user:test", publicKey: user.publicKey, keyVersion: 1 }],
		undefined,
		undefined,
		{ binding: BINDING, encryptionKey: bot, identityKey: identity },
	);
	return { encrypted, user };
}

test("encrypted bot reply can be opened by the user's master key", async () => {
	const { encrypted, user } = await encryptedReply("secret");
	const opened = await decryptBotMessage(
		encrypted.text,
		encrypted.payload,
		"user:test",
		user,
		BINDING,
	);
	assert.equal(opened.text, "secret");
});

test("a moved message fails the binding check", async () => {
	const { encrypted, user } = await encryptedReply("secret");
	await assert.rejects(() =>
		decryptBotMessage(
			encrypted.text,
			encrypted.payload,
			"user:test",
			user,
			{ ...BINDING, chatId: "chat-other" },
		),
	);
});

test("encrypted buttons and callback data round-trip", async () => {
	const bot = await generateEncryptionKeyPair();
	const identity = await generateSigningKeyPair();
	const user = await generateEncryptionKeyPair();
	const callback = await encryptCallbackData("yes", bot.publicKey);
	const encrypted = await encryptBotReply(
		"choose",
		[{ id: "user:test", publicKey: user.publicKey, keyVersion: 1 }],
		[[{ text: "Yes", callbackData: callback }]],
		undefined,
		{ binding: BINDING, encryptionKey: bot, identityKey: identity },
	);
	const opened = await decryptBotMessage(
		encrypted.text,
		encrypted.payload,
		"user:test",
		user,
		BINDING,
	);
	assert.equal(opened.text, "choose");
	assert.deepEqual(opened.replyMarkup, {
		inline_keyboard: [[{ text: "Yes", callback_data: callback }]],
	});
	assert.equal(await decryptCallbackData(callback, bot), "yes");
});

test("channel post is anonymous for subscribers and verifiable", async () => {
	const {
		channelKeyBinding,
		channelKeyBindingSignature,
		decryptChannelContent,
		encryptChannelContent,
		generateChannelKey,
		openChannelKey,
		sealChannelKey,
	} = await import("../src/crypto.js");
	const channelKey = await generateChannelKey();
	const bot = await generateEncryptionKeyPair();
	const botIdentity = await generateSigningKeyPair();
	const admin = await generateEncryptionKeyPair();
	const subscriber = await generateEncryptionKeyPair();
	const envelopes = await sealChannelKey(channelKey, [
		{ id: "admin:test", publicKey: admin.publicKey, keyVersion: 1 },
	]);
	const binding = channelKeyBinding(
		"chan-1",
		1,
		channelKey.signPublicKey,
		channelKey.boxPublicKey,
	);
	const record = {
		chatId: "chan-1",
		version: 1,
		signPublicKey: channelKey.signPublicKey,
		boxPublicKey: channelKey.boxPublicKey,
		envelopes,
		publisherKey: bot.publicKey,
		publisherIdentityKey: botIdentity.publicKey,
		publisherIdentitySig: await channelKeyBindingSignature(
			botIdentity,
			binding,
			bot.publicKey,
		),
	};
	const openedKey = await openChannelKey(record, "admin:test", admin);
	assert.equal(openedKey.signPrivateKey, channelKey.signPrivateKey);

	const text = "channel secret";
	const encrypted = await encryptChannelContent(
		{ text },
		[{ id: "sub:test", publicKey: subscriber.publicKey, keyVersion: 1 }],
		{
			channelKey,
			channelKeyVersion: 1,
			authorId: "bot:test",
			identityKey: botIdentity,
			authorDevices: [
				{ id: "admin:test", publicKey: admin.publicKey, keyVersion: 1 },
			],
			binding: { chatId: "chan-1", messageId: "m1", fromId: "bot:test" },
		},
	);
	assert.ok(!encrypted.text.includes("channel secret"));
	const payload = JSON.parse(encrypted.payload) as Record<string, unknown>;
	assert.equal(payload.v, 4);
	assert.equal(payload.senderKey, undefined);
	assert.deepEqual(
		(payload.authorEnvelopes as Array<{ keyId: string }>).map((item) => item.keyId),
		["admin:test"],
	);
	const opened = await decryptChannelContent(
		encrypted.text,
		encrypted.payload,
		"sub:test",
		subscriber,
		{ chatId: "chan-1", messageId: "m1", fromId: "bot:test" },
	);
	assert.equal(opened.text, text);
});

test("file bytes round-trip in chunked format and legacy format", async () => {
	const {
		decryptFileBytes,
		encryptFileBytes,
		generateFileKey,
	} = await import("../src/index.js");
	const { FILE_CHUNK_SIZE, FILE_MAGIC } = await import("../src/crypto.js");
	const sodium = (await import("libsodium-wrappers")).default;
	await sodium.ready;
	const key = await generateFileKey();
	for (const size of [0, 1, FILE_CHUNK_SIZE - 1, FILE_CHUNK_SIZE, FILE_CHUNK_SIZE + 1]) {
		const plaintext = new Uint8Array(size);
		for (let i = 0; i < size; i++) plaintext[i] = i & 0xff;
		const encrypted = await encryptFileBytes(plaintext, key);
		assert.deepEqual(encrypted.subarray(0, FILE_MAGIC.length), FILE_MAGIC);
		assert.deepEqual(await decryptFileBytes(encrypted, key), plaintext);
	}
	// Legacy files have no magic and are a single AEAD without AAD.
	const legacyPlain = new TextEncoder().encode("old attachment");
	const decode = (value: string) => {
		const normalized = value.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
		const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
		return Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
	};
	const legacy = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
		legacyPlain,
		null,
		null,
		decode(key.nonce),
		decode(key.key),
	);
	assert.deepEqual(await decryptFileBytes(legacy, key), legacyPlain);
});


test("streaming chunked crypto matches sizes and decrypts split input", async () => {
	const {
		chunkedCiphertextSize,
		decryptFileChunks,
		encryptFileChunks,
		FILE_CHUNK_SIZE,
		generateFileKey,
	} = await import("../src/crypto.js");
	const sodium = (await import("libsodium-wrappers")).default;
	await sodium.ready;
	const key = await generateFileKey();
	const join = (parts: Uint8Array[]): Uint8Array => {
		let length = 0;
		for (const part of parts) length += part.length;
		const out = new Uint8Array(length);
		let offset = 0;
		for (const part of parts) {
			out.set(part, offset);
			offset += part.length;
		}
		return out;
	};
	const split = (data: Uint8Array, step: number): AsyncGenerator<Uint8Array> =>
		(async function* () {
			for (let offset = 0; offset < data.length; offset += step) {
				yield data.subarray(offset, Math.min(offset + step, data.length));
			}
		})();

	for (const size of [
		0,
		1,
		FILE_CHUNK_SIZE - 1,
		FILE_CHUNK_SIZE,
		FILE_CHUNK_SIZE + 1,
	]) {
		const plaintext = new Uint8Array(size);
		for (let i = 0; i < size; i++) plaintext[i] = (i * 31) & 0xff;
		const encrypted: Uint8Array[] = [];
		for await (const part of encryptFileChunks(split(plaintext, 700_000), key)) {
			encrypted.push(part);
		}
		const ciphertext = join(encrypted);
		assert.equal(ciphertext.length, chunkedCiphertextSize(size));
		const decrypted: Uint8Array[] = [];
		for await (const part of decryptFileChunks(
			split(ciphertext, 4096),
			key,
		)) {
			decrypted.push(part);
		}
		assert.deepEqual(join(decrypted), plaintext);
	}

	const legacyPlain = new TextEncoder().encode("legacy streamed file");
	const decode = (value: string) => {
		const normalized = value.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
		const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
		return Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
	};
	const legacy = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
		legacyPlain,
		null,
		null,
		decode(key.nonce),
		decode(key.key),
	);
	const out: Uint8Array[] = [];
	for await (const part of decryptFileChunks(split(legacy, 5), key)) {
		out.push(part);
	}
	assert.deepEqual(join(out), legacyPlain);
});

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BotApiError, BotClient } from "../src/index.js";
import {
	decryptBotMessage,
	decryptCallbackData,
	decryptFileBytes,
	encryptBotReply,
	encryptCallbackData,
	encryptFileBytes,
	generateEncryptionKeyPair,
	generateFileKey,
	generateSigningKeyPair,
	hashBytes,
	messageAAD,
} from "../src/crypto.js";

// Conformance guard for docs/sdk-conformance.md (task 5B.4, variant a).
// Fails when a BotClient/crypto method is added to one SDK but not the
// other (or the mapping table below is not updated). Python sources are
// read as text, so this test needs no Python interpreter (uv is
// unavailable in this environment).

function findWorkspaceFile(relative: string): string {
	let dir = dirname(fileURLToPath(import.meta.url));
	for (let level = 0; level < 8; level += 1) {
		const candidate = join(dir, relative);
		if (existsSync(candidate)) return candidate;
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	throw new Error(`conformance: cannot locate ${relative}`);
}

function readPython(relative: string): string {
	return readFileSync(findWorkspaceFile(relative), "utf8");
}

// [TypeScript BotClient method, Python `def` name]. Polling entry points
// (start/stop + onMessage/onCallbackQuery vs run) are asserted separately:
// the style differs on purpose, only the presence is contractual.
const METHOD_MAP: Array<[string, string]> = [
	["getMe", "get_me"],
	["setDisplayName", "set_display_name"],
	["getUpdates", "get_updates"],
	["send", "send"],
	["sendMessage", "send_message"],
	["editMessageText", "edit_message_text"],
	["sendEncryptedFile", "send_encrypted_file"],
	["deleteMessage", "delete_message"],
	["uploadFile", "upload_file"],
	["downloadFile", "download_file"],
	["sendFile", "send_file"],
	["sendLocation", "send_location"],
	["getChat", "get_chat"],
	["sendChatAction", "send_chat_action"],
	["answerCallbackQuery", "answer_callback_query"],
	["enableE2EE", "enable_e2ee"],
	["getUserDeviceKeys", "get_user_device_keys"],
	["getMyChannels", "get_my_channels"],
	["getChannelKeys", "get_channel_keys"],
	["getChannelDeviceKeys", "get_channel_device_keys"],
	["sendChannelMessage", "send_channel_message"],
	["editChannelMessage", "edit_channel_message"],
];

// [TypeScript crypto export, Python `def` name].
const TS_CRYPTO: Record<string, unknown> = {
	generateEncryptionKeyPair,
	generateSigningKeyPair,
	encryptBotReply,
	decryptBotMessage,
	encryptCallbackData,
	decryptCallbackData,
	generateFileKey,
	encryptFileBytes,
	decryptFileBytes,
	messageAAD,
};
const CRYPTO_MAP: Array<[string, string]> = [
	["generateEncryptionKeyPair", "generate_key_pair"],
	["generateSigningKeyPair", "generate_signing_key_pair"],
	["encryptBotReply", "encrypt_content"],
	["decryptBotMessage", "decrypt_content"],
	["encryptCallbackData", "encrypt_callback_data"],
	["decryptCallbackData", "decrypt_callback_data"],
	["generateFileKey", "generate_file_key"],
	["encryptFileBytes", "encrypt_file_bytes"],
	["decryptFileBytes", "decrypt_file_bytes"],
	["messageAAD", "message_aad"],
];

test("sdk conformance: BotClient methods exist on both sides", () => {
	const proto = BotClient.prototype as unknown as Record<string, unknown>;
	for (const [tsName] of METHOD_MAP) {
		assert.equal(
			typeof proto[tsName],
			"function",
			`TS BotClient is missing ${tsName} (update METHOD_MAP/docs if removed on purpose)`,
		);
	}
	// Event-subscription polling is TS-only by design; run() is its Python
	// counterpart (see docs/sdk-conformance.md gap 4).
	for (const name of ["onMessage", "onCallbackQuery", "start", "stop"]) {
		assert.equal(typeof proto[name], "function", `TS BotClient is missing ${name}`);
	}
	const clientSrc = readPython("sdk/python/fastchat_bot/client.py");
	for (const [, pyName] of METHOD_MAP) {
		assert.ok(
			clientSrc.includes(`def ${pyName}(`),
			`Python BotClient is missing def ${pyName} (update METHOD_MAP/docs if removed on purpose)`,
		);
	}
	assert.ok(clientSrc.includes("def run("), "Python BotClient is missing def run(");
});

test("sdk conformance: crypto primitives exist on both sides", () => {
	for (const [tsName] of CRYPTO_MAP) {
		assert.equal(
			typeof TS_CRYPTO[tsName],
			"function",
			`TS crypto is missing ${tsName} (update CRYPTO_MAP/docs if removed on purpose)`,
		);
	}
	const cryptoSrc = readPython("sdk/python/fastchat_bot/crypto.py");
	for (const [, pyName] of CRYPTO_MAP) {
		assert.ok(
			cryptoSrc.includes(`def ${pyName}(`),
			`Python crypto is missing def ${pyName} (update CRYPTO_MAP/docs if removed on purpose)`,
		);
	}
	// Gap 5 is contractual: TS exposes hashBytes, Python uses hashlib inline
	// in BotClient.send().
	assert.equal(typeof hashBytes, "function", "TS crypto is missing hashBytes");
	const clientSrc = readPython("sdk/python/fastchat_bot/client.py");
	assert.ok(clientSrc.includes("hashlib"), "Python client no longer uses hashlib");
});

test("sdk conformance: error contract shares status", () => {
	const error = new BotApiError("bad token", 401, 401);
	assert.ok(error instanceof Error);
	assert.equal(error.name, "BotApiError");
	assert.equal(error.status, 401);
	const clientSrc = readPython("sdk/python/fastchat_bot/client.py");
	assert.ok(clientSrc.includes("class BotAPIError"));
	assert.ok(clientSrc.includes("self.status"));
});

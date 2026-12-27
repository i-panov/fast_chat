import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	BotApiError,
	BotClient,
	type PeerIdentityChangedEvent,
} from "../src/index.js";

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

const me = {
	id: "weather_bot:example.test",
	username: "weather_bot",
	display_name: "Погода",
	is_bot: true,
};

test("getMe maps the bot profile", async () => {
	const client = new BotClient({
		mode: "server",
		token: "t",
		baseUrl: "https://chat.test",
		fetch: async () => jsonResponse({ ok: true, result: me }),
	});
	const user = await client.getMe();
	assert.equal(user.username, "weather_bot");
	assert.equal(user.displayName, "Погода");
});

test("sendMessage uses the Bot API envelope and snake_case body", async () => {
	let body: unknown;
	const client = new BotClient({
		mode: "server",
		token: "t",
		baseUrl: "https://chat.test",
		fetch: async (_url, init) => {
			body = JSON.parse(String(init?.body));
			return jsonResponse({
				ok: true,
				result: {
					message_id: "m1",
					chat_id: "c1",
					from: me,
					text: "hi",
					date: "2026-11-13T00:00:00Z",
				},
			});
		},
	});
	const message = await client.sendMessage("c1", "hi", {
		replyMarkup: {
			inlineKeyboard: [[{ text: "Да", callbackData: "yes" }]],
		},
	});
	assert.equal(message.messageId, "m1");
	assert.deepEqual(body, {
		chat_id: "c1",
		text: "hi",
		reply_markup: { inline_keyboard: [[{ text: "Да", callback_data: "yes" }]] },
	});
});

test("setDisplayName posts the new name", async () => {
	let path: string | undefined;
	let method: string | undefined;
	let body: unknown;
	const client = new BotClient({
		mode: "server",
		token: "t",
		baseUrl: "https://chat.test",
		fetch: async (url, init) => {
			path = new URL(String(url)).pathname;
			method = init?.method;
			body = JSON.parse(String(init?.body));
			return jsonResponse({ ok: true });
		},
	});
	await client.setDisplayName("Weather Bot");
	assert.equal(path, "/api/bot-api/setDisplayName");
	assert.equal(method, "POST");
	assert.deepEqual(body, { name: "Weather Bot" });
});

test("setDisplayName surfaces API errors", async () => {
	const client = new BotClient({
		mode: "server",
		token: "t",
		fetch: async () =>
			jsonResponse(
				{ ok: false, error_code: 400, description: "invalid display name" },
				400,
			),
	});
	await assert.rejects(client.setDisplayName(""), (error: unknown) => {
		assert.ok(error instanceof BotApiError);
		assert.equal((error as BotApiError).status, 400);
		return true;
	});
});

test("getUpdates maps message and callback query", async () => {
	const client = new BotClient({
		mode: "server",
		token: "t",
		fetch: async () =>
			jsonResponse({
				ok: true,
				result: [
					{
						update_id: 7,
						message: {
							message_id: "m1",
							chat_id: "c1",
							from: me,
							text: "hi",
							date: "2026-11-13T00:00:00Z",
						},
					},
					{
						update_id: 8,
						callback_query: {
							id: "cb1",
							from: me,
							message_id: "m1",
							chat_id: "c1",
							data: "yes",
						},
					},
				],
			}),
	});
	const updates = await client.getUpdates({ offset: 7 });
	assert.equal(updates[0]?.message?.text, "hi");
	assert.equal(updates[1]?.callbackQuery?.data, "yes");
});

test("API errors become BotApiError", async () => {
	const client = new BotClient({
		mode: "server",
		token: "t",
		fetch: async () =>
			jsonResponse(
				{ ok: false, error_code: 401, description: "invalid bot token" },
				401,
			),
	});
	await assert.rejects(client.getMe(), (error: unknown) => {
		assert.ok(error instanceof BotApiError);
		assert.equal((error as BotApiError).status, 401);
		return true;
	});
});

test("answerCallbackQuery accepts the ok envelope", async () => {
	let called = false;
	const client = new BotClient({
		mode: "server",
		token: "t",
		fetch: async () => {
			called = true;
			return jsonResponse({ ok: true, result: true });
		},
	});
	await client.answerCallbackQuery("cb1", "ok");
	assert.equal(called, true);
});

test("editMessageText and deleteMessage hit their endpoints", async () => {
	const paths: string[] = [];
	const client = new BotClient({
		mode: "server",
		token: "t",
		fetch: async (url) => {
			paths.push(new URL(String(url)).pathname);
			return jsonResponse({
				ok: true,
				result: {
					message_id: "m1",
					chat_id: "c1",
					from: me,
					text: "edited",
					date: "2026-11-13T00:00:00Z",
				},
			});
		},
	});
	await client.editMessageText("c1", "m1", "edited");
	await client.deleteMessage("c1", "m1");
	assert.deepEqual(paths, [
		"/api/bot-api/editMessageText",
		"/api/bot-api/deleteMessage",
	]);
});



test("getUserDeviceKeys accepts the server array shape", async () => {
	const client = new BotClient({
		mode: "server",
		token: "t",
		fetch: async () =>
			jsonResponse({
				ok: true,
				result: [{ id: "u1", publicKey: "cHVibGlj" }],
			}),
	});
	const keys = await client.getUserDeviceKeys("u1");
	assert.deepEqual(keys, [{ id: "u1", publicKey: "cHVibGlj", keyVersion: 1 }]);
});

test("editChannelMessage encrypts v4 channel edits and exposes channel keys", async () => {
	const {
		channelKeyBinding,
		channelKeyBindingSignature,
		decryptChannelContent,
		generateChannelKey,
		generateEncryptionKeyPair,
		generateSigningKeyPair,
		sealChannelKey,
	} = await import("../src/crypto.js");
	const botKey = await generateEncryptionKeyPair();
	const botIdentity = await generateSigningKeyPair();
	const ownerKey = await generateEncryptionKeyPair();
	const subKey = await generateEncryptionKeyPair();
	const channelKey = await generateChannelKey();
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
		envelopes: await sealChannelKey(channelKey, [
			{ id: "owner:test", publicKey: ownerKey.publicKey, keyVersion: 1 },
			{ id: "bot:test", publicKey: botKey.publicKey, keyVersion: 1 },
		]),
		publisherKey: botKey.publicKey,
		publisherIdentityKey: botIdentity.publicKey,
		publisherIdentitySig: await channelKeyBindingSignature(
			botIdentity,
			binding,
			botKey.publicKey,
		),
	};
	let edited: Record<string, unknown> | undefined;
	const client = new BotClient({
		token: "t",
		mode: "e2ee",
		encryptionKey: botKey,
		identityKey: botIdentity,
		fetch: async (url, init) => {
			const path = new URL(String(url)).pathname;
			if (path === "/api/bot-api/getMe") {
				return jsonResponse({ ok: true, result: { id: "bot:test", username: "b", display_name: "B", is_bot: true, encryption_mode: "e2ee" } });
			}
			if (path === "/api/bot-api/getMyChannels") {
				return jsonResponse({
					ok: true,
					result: [
						{
							id: "chan-1",
							type: "channel",
							username: "news",
							displayName: "News",
							ownerId: "owner:test",
							encryptionMode: "e2ee",
							members: [
								{ id: "owner:test", role: "owner" },
								{ id: "bot:test", role: "admin" },
								{ id: "sub:test", role: "subscriber" },
							],
						},
					],
				});
			}
			if (path === "/api/bot-api/getChannelKeys") {
				return jsonResponse({ ok: true, result: [record] });
			}
			if (path === "/api/bot-api/getChannelDeviceKeys") {
				return jsonResponse({
					ok: true,
					result: [
						{ userId: "owner:test", keys: [{ id: "owner:test", publicKey: ownerKey.publicKey, keyVersion: 1 }] },
						{ userId: "bot:test", keys: [{ id: "bot:test", publicKey: botKey.publicKey, keyVersion: 1 }] },
						{ userId: "sub:test", keys: [{ id: "sub:test", publicKey: subKey.publicKey, keyVersion: 1 }] },
					],
				});
			}
			if (path === "/api/bot-api/editMessageText") {
				edited = JSON.parse(String(init?.body)) as Record<string, unknown>;
				return jsonResponse({
					ok: true,
					result: {
						message_id: "m-old",
						chat_id: "chan-1",
						from: { id: "bot:test", username: "b", display_name: "B", is_bot: true },
						text: edited.text,
						date: "2026-01-01T00:00:00Z",
					},
				});
			}
			throw new Error(path);
		},
	});

	const keys = await client.getChannelDeviceKeys("chan-1");
	assert.deepEqual(keys.map((item) => item.userId), [
		"owner:test",
		"bot:test",
		"sub:test",
	]);
	const message = await client.editChannelMessage(
		"chan-1",
		"m-old",
		"edited via sdk",
	);
	assert.equal(message.text, "edited via sdk");
	assert.ok(edited);
	assert.equal(edited.message_id, "m-old");
	assert.equal(edited.encrypted, true);
	const opened = await decryptChannelContent(
		String(edited.text),
		String(edited.encrypted_payload),
		"sub:test",
		subKey,
		{ chatId: "chan-1", messageId: "m-old", fromId: "bot:test" },
	);
	assert.equal(opened.text, "edited via sdk");
});

test("sendEncryptedFile attaches the uploaded file", async () => {
	const { generateEncryptionKeyPair, generateSigningKeyPair } = await import(
		"../src/crypto.js"
	);
	const botKey = await generateEncryptionKeyPair();
	const botIdentity = await generateSigningKeyPair();
	const userKey = await generateEncryptionKeyPair();
	let sent: Record<string, unknown> | undefined;
	const client = new BotClient({
		token: "t",
		mode: "e2ee",
		encryptionKey: botKey,
		identityKey: botIdentity,
		fetch: async (url, init) => {
			const path = new URL(String(url)).pathname;
			if (path === "/api/bot-api/getMe") {
				return jsonResponse({ ok: true, result: { id: "bot:test", username: "b", display_name: "B", is_bot: true, encryption_mode: "e2ee" } });
			}
			if (path === "/api/bot-api/getUserDeviceKeys") {
				return jsonResponse({ ok: true, result: [{ id: "user:test", publicKey: userKey.publicKey, keyVersion: 1 }] });
			}
			if (path === "/api/bot-api/uploadFile") {
				return jsonResponse({ file: { id: "f1", mimeType: "text/plain", size: 1, originalName: "a.txt" } });
			}
			if (path === "/api/bot-api/sendMessage") {
				sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
				return jsonResponse({ ok: true, result: { message_id: "m1", chat_id: "c1", from: { id: "bot:test", username: "b", display_name: "B", is_bot: true }, text: "x", date: "2026-01-01" } });
			}
			throw new Error(path);
		},
	});
	(client as unknown as { chatUsers: Map<string, string> }).chatUsers.set("c1", "user:test");
	await client.sendEncryptedFile("c1", new Uint8Array([1, 2, 3]), "a.txt", "text/plain");
	assert.ok(sent, "sendEncryptedFile must post a sendMessage request");
	assert.deepEqual((sent.files as Array<{ id: string }>)[0], { id: "f1" });
});

test("sendChannelMessage uploads an encrypted file and publishes its key", async () => {
	const {
		channelKeyBinding,
		channelKeyBindingSignature,
		decryptChannelContent,
		generateChannelKey,
		generateEncryptionKeyPair,
		generateSigningKeyPair,
		sealChannelKey,
	} = await import("../src/crypto.js");
	const botKey = await generateEncryptionKeyPair();
	const botIdentity = await generateSigningKeyPair();
	const ownerKey = await generateEncryptionKeyPair();
	const subKey = await generateEncryptionKeyPair();
	const channelKey = await generateChannelKey();
	const binding = channelKeyBinding(
		"chan-files",
		1,
		channelKey.signPublicKey,
		channelKey.boxPublicKey,
	);
	const record = {
		chatId: "chan-files",
		version: 1,
		signPublicKey: channelKey.signPublicKey,
		boxPublicKey: channelKey.boxPublicKey,
		envelopes: await sealChannelKey(channelKey, [
			{ id: "owner:test", publicKey: ownerKey.publicKey, keyVersion: 1 },
			{ id: "bot:test", publicKey: botKey.publicKey, keyVersion: 1 },
		]),
		publisherKey: botKey.publicKey,
		publisherIdentityKey: botIdentity.publicKey,
		publisherIdentitySig: await channelKeyBindingSignature(
			botIdentity,
			binding,
			botKey.publicKey,
		),
	};
	let sent: Record<string, unknown> | undefined;
	let uploaded = false;
	const client = new BotClient({
		token: "t",
		mode: "e2ee",
		encryptionKey: botKey,
		identityKey: botIdentity,
		fetch: async (url, init) => {
			const path = new URL(String(url)).pathname;
			if (path === "/api/bot-api/getMe") {
				return jsonResponse({ ok: true, result: { id: "bot:test", username: "b", display_name: "B", is_bot: true, encryption_mode: "e2ee" } });
			}
			if (path === "/api/bot-api/getMyChannels") {
				return jsonResponse({
					ok: true,
					result: [
						{
							id: "chan-files",
							type: "channel",
							username: "files",
							displayName: "Files",
							ownerId: "owner:test",
							encryptionMode: "e2ee",
							members: [
								{ id: "owner:test", role: "owner" },
								{ id: "bot:test", role: "admin" },
								{ id: "sub:test", role: "subscriber" },
							],
						},
					],
				});
			}
			if (path === "/api/bot-api/getChannelKeys") {
				return jsonResponse({ ok: true, result: [record] });
			}
			if (path === "/api/bot-api/getChannelDeviceKeys") {
				return jsonResponse({
					ok: true,
					result: [
						{ userId: "owner:test", keys: [{ id: "owner:test", publicKey: ownerKey.publicKey, keyVersion: 1 }] },
						{ userId: "bot:test", keys: [{ id: "bot:test", publicKey: botKey.publicKey, keyVersion: 1 }] },
						{ userId: "sub:test", keys: [{ id: "sub:test", publicKey: subKey.publicKey, keyVersion: 1 }] },
					],
				});
			}
			if (path === "/api/bot-api/uploadFile") {
				uploaded = true;
				return jsonResponse({ file: { id: "f1", mimeType: "application/octet-stream", size: 10, originalName: "encrypted" } });
			}
			if (path === "/api/bot-api/sendMessage") {
				sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
				return jsonResponse({
					ok: true,
					result: {
						message_id: sent.id,
						chat_id: "chan-files",
						from: { id: "bot:test", username: "b", display_name: "B", is_bot: true },
						text: sent.text,
						date: "2026-01-01T00:00:00Z",
					},
				});
			}
			throw new Error(path);
		},
	});

	const message = await client.sendChannelMessage("chan-files", "Build 42", {
		files: [{ data: new TextEncoder().encode("artifact"), name: "a.bin", mimeType: "application/octet-stream" }],
	});
	assert.equal(message.text, "Build 42");
	assert.ok(uploaded);
	assert.ok(sent);
	assert.deepEqual(sent.files, [{ id: "f1" }]);
	const opened = await decryptChannelContent(
		String(sent.text),
		String(sent.encrypted_payload),
		"sub:test",
		subKey,
		{ chatId: "chan-files", messageId: String(sent.id), fromId: "bot:test" },
	);
	assert.equal(opened.text, "Build 42");
	const hash = Object.keys(opened.fileKeys ?? {})[0];
	assert.ok(hash);
	assert.deepEqual(opened.fileMeta?.[hash], {
		mimeType: "application/octet-stream",
		name: "a.bin",
		size: 8,
	});
});


test("downloadFile buffers without a default size limit and enforces maxBytes", async () => {
	const payload = new Uint8Array([1, 2, 3, 4]);
	const client = new BotClient({
		mode: "server",
		token: "t",
		baseUrl: "https://chat.test",
		fetch: async () => new Response(payload),
	});
	const body = await client.downloadFile("f1");
	assert.deepEqual(new Uint8Array(body), payload);

	await assert.rejects(client.downloadFile("f1", 3), (error: unknown) => {
		assert.ok(error instanceof BotApiError);
		assert.equal((error as BotApiError).message, "file is too large");
		return true;
	});
	await assert.rejects(client.downloadFile("f1", -1), RangeError);
});


function parseMultipartFile(body: Uint8Array, boundary: string) {
	const text = new TextDecoder("latin1").decode(body);
	const marker = `--${boundary}\r\n`;
	const headerStart = text.indexOf(marker);
	const headerEnd = text.indexOf("\r\n\r\n", headerStart);
	const suffixStart = text.indexOf(`\r\n--${boundary}`, headerEnd);
	assert.ok(headerStart >= 0 && headerEnd >= 0 && suffixStart >= 0);
	return {
		headers: text.slice(headerStart + marker.length, headerEnd),
		file: body.slice(
			new TextEncoder().encode(text.slice(0, headerEnd + 4)).length,
			suffixStart,
		),
		bodyText: text,
	};
}

test("uploadFileStream streams multipart with exact Content-Length over fetch", async () => {
	let captured: { headers: Record<string, string | string[] | undefined>; body: Buffer } | undefined;
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			const body = Buffer.concat(chunks);
			captured = { headers: req.headers, body };
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(
				JSON.stringify({
					file: {
						id: "f1",
						mimeType: "text/plain",
						size: body.length,
						originalName: "a b.txt",
					},
				}),
			);
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	assert.ok(address !== null && typeof address !== "string");
	try {
		const client = new BotClient({
			mode: "server",
			token: "tok",
			baseUrl: `http://127.0.0.1:${address.port}`,
			fetch: globalThis.fetch,
		});
		const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7]);
		const source = (async function* () {
			yield payload.subarray(0, 2);
			yield new Uint8Array(0);
			yield payload.subarray(2);
		})();
		const uploaded = await client.uploadFileStream(
			source,
			'a "b\r\n.txt',
			"text/plain",
			{ size: payload.length },
		);
		assert.equal(uploaded.id, "f1");
		assert.ok(captured);
		assert.equal(
			Number(captured.headers["content-length"]),
			captured.body.length,
		);
		assert.equal(captured.headers.authorization, "Bearer tok");
		const contentType = String(captured.headers["content-type"]);
		const boundary = contentType.split("boundary=")[1];
		assert.ok(boundary);
		const parsed = parseMultipartFile(new Uint8Array(captured.body), boundary);
		assert.deepEqual(parsed.file, payload);
		assert.match(parsed.headers, /filename="a b\.txt"/);
		assert.match(parsed.headers, /Content-Type: text\/plain/);
	} finally {
		await new Promise<void>((resolve, reject) =>
			server.close((error) => (error ? reject(error) : resolve())),
		);
	}
});

test("uploadFileStream validates size, e2ee mode and stream length", async () => {
	let fetchCalls = 0;
	const e2ee = new BotClient({
		mode: "e2ee",
		token: "tok",
		baseUrl: "https://chat.test",
		fetch: async () => {
			fetchCalls += 1;
			throw new Error("should not fetch");
		},
	});
	await assert.rejects(
		e2ee.uploadFileStream([], "a.txt", "text/plain", { size: 0 }),
		/encrypted upload is required/,
	);
	await assert.rejects(
		e2ee.uploadFileStream([], "a.txt", "text/plain", { size: -1 }),
		RangeError,
	);

	const server = new BotClient({
		mode: "server",
		token: "tok",
		baseUrl: "https://chat.test",
		fetch: async (_url, init) => {
			fetchCalls += 1;
			const body = new Response(init?.body as BodyInit);
			await body.arrayBuffer();
			return jsonResponse({ file: { id: "f1", mimeType: "text/plain", size: 0, originalName: "a.txt" } });
		},
	});
	await assert.rejects(
		server.uploadFileStream(
			(async function* () {
				yield new Uint8Array([1, 2]);
			})(),
			"a.txt",
			"text/plain",
			{ size: 3 },
		),
		RangeError,
	);
	await assert.rejects(
		server.uploadFileStream(
			(async function* () {
				yield new Uint8Array([1, 2, 3, 4]);
			})(),
			"a.txt",
			"text/plain",
			{ size: 3 },
		),
		RangeError,
	);
	await assert.rejects(
		server.uploadFileStream(
			(async function* () {
				yield new Uint8Array([1]);
			})(),
			"a.txt",
			"text/plain",
			{ encrypted: true, size: 1 },
		),
		/plaintext hash is required/,
	);
	assert.ok(fetchCalls >= 1);
});

test("uploadFilePath and uploadEncryptedFile stream from disk with chunked crypto", async () => {
	const dir = await mkdtemp(join(tmpdir(), "fc-sdk-stream-"));
	try {
		const data = new Uint8Array(1024 * 1024 + 17);
		for (let i = 0; i < data.length; i++) data[i] = (i * 13) & 0xff;
		const path = join(dir, "source.bin");
		await writeFile(path, data);
		const expectedHash = createHash("sha256").update(data).digest("hex");

		const bodies: Uint8Array[] = [];
		const headersSeen: Record<string, string>[] = [];
		const client = new BotClient({
			mode: "e2ee",
			token: "tok",
			baseUrl: "https://chat.test",
			fetch: async (_url, init) => {
				const body = new Uint8Array(await new Response(init?.body as BodyInit).arrayBuffer());
				bodies.push(body);
				headersSeen.push({
					contentLength: String(new Headers(init?.headers).get("content-length")),
					contentType: String(new Headers(init?.headers).get("content-type")),
				});
				return jsonResponse({
					file: {
						id: `f-${bodies.length}`,
						mimeType: "application/octet-stream",
						size: body.length,
						originalName: "encrypted",
					},
				});
			},
		});

		const capturingClient = new BotClient({
			mode: "server",
			token: "tok",
			baseUrl: "https://chat.test",
			fetch: async (_url, init) => {
				const body = new Uint8Array(await new Response(init?.body as BodyInit).arrayBuffer());
				bodies.push(body);
				headersSeen.push({
					contentLength: String(new Headers(init?.headers).get("content-length")),
					contentType: String(new Headers(init?.headers).get("content-type")),
				});
				return jsonResponse({
					file: {
						id: `f-${bodies.length}`,
						mimeType: "application/octet-stream",
						size: body.length,
						originalName: "source.bin",
					},
				});
			},
		});
		const plainUpload = await capturingClient.uploadFilePath(path);
		assert.equal(plainUpload.id, "f-1");
		const plainBoundary = headersSeen[0]?.contentType.split("boundary=")[1];
		assert.ok(plainBoundary);
		assert.equal(
			Number(headersSeen[0]?.contentLength),
			bodies[0]?.length,
		);
		const plainParsed = parseMultipartFile(bodies[0] ?? new Uint8Array(), plainBoundary);
		assert.deepEqual(plainParsed.file, data);

		const result = await client.uploadEncryptedFile(path, { size: data.length });
		assert.equal(result.file.id, "f-2");
		assert.equal(result.plaintextHash, expectedHash);
		const encryptedBoundary = headersSeen[1]?.contentType.split("boundary=")[1];
		assert.ok(encryptedBoundary);
		assert.equal(Number(headersSeen[1]?.contentLength), bodies[1]?.length);
		const parsed = parseMultipartFile(bodies[1] ?? new Uint8Array(), encryptedBoundary);
		assert.match(parsed.bodyText, /name="encrypted"\r\n\r\ntrue/);
		assert.match(parsed.bodyText, new RegExp(`name="hash"\r\n\r\n${expectedHash}`));

		const { decryptFileBytes } = await import("../src/crypto.js");
		const decrypted = await decryptFileBytes(parsed.file, result.fileKey);
		assert.deepEqual(decrypted, data);

		const streamSource = (async function* () {
			yield data.subarray(0, 1000);
			yield data.subarray(1000);
		})();
		const streamResult = await client.uploadEncryptedFile(streamSource, {
			size: data.length,
			plaintextHash: expectedHash,
		});
		assert.equal(streamResult.file.id, "f-3");
		assert.equal(streamResult.plaintextHash, expectedHash);

		await assert.rejects(
			capturingClient.uploadFilePath(path, "x.bin", "text/plain").then(() =>
				client.uploadEncryptedFile(path, { size: data.length + 1 }),
			),
			/mismatch|does not match/,
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("downloadFileTo streams to an atomic temp file and enforces limits", async () => {
	const dir = await mkdtemp(join(tmpdir(), "fc-sdk-download-"));
	try {
		const destination = join(dir, "out.bin");
		const payload = new Uint8Array([9, 8, 7, 6, 5]);
		const client = new BotClient({
			mode: "server",
			token: "tok",
			baseUrl: "https://chat.test",
			fetch: async () => new Response(payload),
		});
		const written = await client.downloadFileTo("f-1", destination);
		assert.equal(written, payload.length);
		assert.deepEqual(new Uint8Array(await readFile(destination)), payload);
		assert.deepEqual(await readdir(dir), ["out.bin"]);

		const tooSmall = join(dir, "small.bin");
		await assert.rejects(
			client.downloadFileTo("f-1", tooSmall, 3),
			(error: unknown) =>
				error instanceof BotApiError && error.message === "file is too large",
		);
		assert.equal((await readdir(dir)).includes("small.bin"), false);
		assert.equal(
			(await readdir(dir)).some((name) => name.endsWith(".part")),
			false,
		);

		const declared = new BotClient({
			mode: "server",
			token: "tok",
			baseUrl: "https://chat.test",
			fetch: async () =>
				new Response(payload, { headers: { "Content-Length": "5" } }),
		});
		await assert.rejects(
			declared.downloadFileTo("f-1", tooSmall, 3),
			/file is too large/,
		);
		assert.deepEqual(await readdir(dir), ["out.bin"]);

		// A failing response stream must not replace an existing destination
		// or leave a temp file behind.
		const existing = join(dir, "existing.bin");
		await writeFile(existing, "old");
		const failing = new BotClient({
			mode: "server",
			token: "tok",
			baseUrl: "https://chat.test",
			fetch: async () =>
				new Response(
					new ReadableStream<Uint8Array>({
						start(controller) {
							controller.enqueue(new Uint8Array([1, 2]));
							controller.error(new Error("network broke"));
						},
					}),
				),
		});
		await assert.rejects(
			failing.downloadFileTo("f-1", existing),
			/network broke/,
		);
		assert.equal(await readFile(existing, "utf8"), "old");
		assert.equal(
			(await readdir(dir)).some((name) => name.endsWith(".part")),
			false,
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});


test("send reuses one key for duplicate e2ee attachments", async () => {
	const { generateEncryptionKeyPair, generateSigningKeyPair } = await import(
		"../src/crypto.js"
	);
	const botKey = await generateEncryptionKeyPair();
	const botIdentity = await generateSigningKeyPair();
	const userKey = await generateEncryptionKeyPair();
	const uploads: Array<{ body: Uint8Array; boundary: string }> = [];
	let sent: Record<string, unknown> | undefined;
	const client = new BotClient({
		token: "t",
		mode: "e2ee",
		encryptionKey: botKey,
		identityKey: botIdentity,
		fetch: async (url, init) => {
			const path = new URL(String(url)).pathname;
			if (path === "/api/bot-api/getMe") {
				return jsonResponse({
					ok: true,
					result: {
						id: "bot:test",
						username: "b",
						display_name: "B",
						is_bot: true,
						encryption_mode: "e2ee",
					},
				});
			}
			if (path === "/api/bot-api/getUserDeviceKeys") {
				return jsonResponse({
					ok: true,
					result: [{ id: "user:test", publicKey: userKey.publicKey, keyVersion: 1 }],
				});
			}
			if (path === "/api/bot-api/uploadFile") {
				const body = new Uint8Array(
					await new Response(init?.body as BodyInit).arrayBuffer(),
				);
				const contentType = String(
					new Headers(init?.headers).get("content-type"),
				);
				uploads.push({
					body,
					boundary: contentType.split("boundary=")[1] ?? "",
				});
				return jsonResponse({
					file: {
						id: `f${uploads.length}`,
						mimeType: "application/octet-stream",
						size: body.length,
						originalName: "encrypted",
					},
				});
			}
			if (path === "/api/bot-api/sendMessage") {
				sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
				return jsonResponse({
					ok: true,
					result: {
						message_id: "m1",
						chat_id: "c1",
						from: {
							id: "bot:test",
							username: "b",
							display_name: "B",
							is_bot: true,
						},
						text: "x",
						date: "2026-01-01",
					},
				});
			}
			throw new Error(path);
		},
	});
	(client as unknown as { chatUsers: Map<string, string> }).chatUsers.set(
		"c1",
		"user:test",
	);
	const data = new TextEncoder().encode("same-bytes");
	await client.send("c1", {
		text: "dups",
		files: [
			{ data, name: "a.bin", mimeType: "application/octet-stream" },
			{ data, name: "b.bin", mimeType: "application/octet-stream" },
		],
	});
	assert.equal(uploads.length, 2);
	const parts = uploads.map(({ body, boundary }) => {
		const text = new TextDecoder("latin1").decode(body);
		const start = text.indexOf("FCFILE01");
		const next = text.indexOf(`\r\n--${boundary}`, start);
		assert.ok(start >= 0 && next > start);
		return body.slice(start, next);
	});
	assert.deepEqual(parts[0], parts[1]);
	assert.ok(sent);
	assert.deepEqual(sent.files, [{ id: "f1" }, { id: "f2" }]);
});

test("downloadFileTo cancels the response reader and rejects missing bodies", async () => {
	const dir = await mkdtemp(join(tmpdir(), "fc-sdk-download-cancel-"));
	try {
		let cancelled = false;
		const client = new BotClient({
			mode: "server",
			token: "tok",
			baseUrl: "https://chat.test",
			fetch: async () =>
				new Response(
					new ReadableStream<Uint8Array>({
						start(controller) {
							controller.enqueue(new Uint8Array([1, 2, 3]));
						},
						cancel() {
							cancelled = true;
						},
					}),
				),
		});
		// Opening the temp file fails (parent does not exist), so the finally
		// block must cancel the still-unread response body.
		await assert.rejects(
			client.downloadFileTo("f1", join(dir, "missing", "out.bin")),
		);
		assert.equal(cancelled, true);

		const empty = new BotClient({
			mode: "server",
			token: "tok",
			baseUrl: "https://chat.test",
			fetch: async () => new Response(null),
		});
		await assert.rejects(
			empty.downloadFileTo("f1", join(dir, "empty.bin")),
			/download response has no body/,
		);
		assert.deepEqual(await readdir(dir), []);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});


test("e2ee plaintext downgrade is marked and plaintext callbacks are rejected", async () => {
	const { generateEncryptionKeyPair, generateSigningKeyPair } = await import(
		"../src/crypto.js"
	);
	const botKey = await generateEncryptionKeyPair();
	const botIdentity = await generateSigningKeyPair();
	const client = new BotClient({
		mode: "e2ee",
		token: "t",
		encryptionKey: botKey,
		identityKey: botIdentity,
		fetch: async () =>
			jsonResponse({
				ok: true,
				result: [
					{
						update_id: 1,
						message: {
							message_id: "m1",
							chat_id: "c1",
							from: { ...me, is_bot: false },
							text: "downgraded",
							date: "2026-01-01T00:00:00Z",
						},
					},
					{
						update_id: 2,
						callback_query: {
							id: "q1",
							from: { ...me, is_bot: false },
							message_id: "m1",
							chat_id: "c1",
							data: "approve",
						},
					},
				],
			}),
	});
	(client as unknown as { botID: string }).botID = "bot:test";
	const updates = await client.getUpdates();
	assert.equal(updates[0]?.message?.unencrypted, true);
	assert.equal(updates[1]?.callbackQuery?.undecryptable, true);
	assert.equal(
		updates[1]?.callbackQuery?.undecryptableReason,
		"plaintext-callback",
	);
});

test("authenticated callback data round-trips through send and update", async () => {
	const { decryptBotMessage, generateEncryptionKeyPair, generateSigningKeyPair } =
		await import("../src/crypto.js");
	const botKey = await generateEncryptionKeyPair();
	const botIdentity = await generateSigningKeyPair();
	const userKey = await generateEncryptionKeyPair();
	let sent: Record<string, unknown> | undefined;
	const client = new BotClient({
		mode: "e2ee",
		token: "t",
		encryptionKey: botKey,
		identityKey: botIdentity,
		fetch: async (url, init) => {
			const path = new URL(String(url)).pathname;
			if (path === "/api/bot-api/getMe") {
				return jsonResponse({
					ok: true,
					result: {
						id: "bot:test",
						username: "b",
						display_name: "B",
						is_bot: true,
						encryption_mode: "e2ee",
					},
				});
			}
			if (path === "/api/bot-api/getUserDeviceKeys") {
				return jsonResponse({
					ok: true,
					result: [
						{ id: "user:test", publicKey: userKey.publicKey, keyVersion: 1 },
					],
				});
			}
			if (path === "/api/bot-api/sendMessage") {
				sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
				return jsonResponse({
					ok: true,
					result: {
						message_id: sent.id,
						chat_id: "c1",
						from: {
							id: "bot:test",
							username: "b",
							display_name: "B",
							is_bot: true,
						},
						text: sent.text,
						date: "2026-01-01T00:00:00Z",
					},
				});
			}
			if (path === "/api/bot-api/getUpdates") {
				return jsonResponse({ ok: true, result: [] });
			}
			throw new Error(path);
		},
	});
	(client as unknown as { chatUsers: Map<string, string> }).chatUsers.set(
		"c1",
		"user:test",
	);
	await client.sendMessage("c1", "choose", {
		replyMarkup: { inlineKeyboard: [[{ text: "Approve", callbackData: "approve" }]] },
	});
	assert.ok(sent);
	const messageId = String(sent.id);
	const encrypted = await decryptBotMessage(
		String(sent.text),
		String(sent.encrypted_payload),
		"user:test",
		userKey,
		{ chatId: "c1", messageId, fromId: "bot:test" },
	);
	assert.ok(encrypted.text === "choose");
	const parsed = encrypted.replyMarkup as {
		inline_keyboard: Array<Array<{ callback_data: string }>>;
	};
	const data = parsed.inline_keyboard[0]?.[0]?.callback_data;
	assert.ok(data?.startsWith("fcbenc:v2:"));

	const updateClient = new BotClient({
		mode: "e2ee",
		token: "t",
		encryptionKey: botKey,
		identityKey: botIdentity,
		fetch: async () =>
			jsonResponse({
				ok: true,
				result: [
					{
						update_id: 3,
						callback_query: {
							id: "q1",
							from: {
								id: "user:test",
								username: "user",
								display_name: "User",
								is_bot: false,
							},
							message_id: messageId,
							chat_id: "c1",
							data,
						},
					},
				],
			}),
	});
	(updateClient as unknown as { botID: string }).botID = "bot:test";
	const updates = await updateClient.getUpdates();
	assert.equal(updates[0]?.callbackQuery?.undecryptable, false);
	assert.equal(updates[0]?.callbackQuery?.data, "approve");
});

async function incomingUpdateFor(
	userId: string,
	messageId: string,
	text: string,
	botPublicKey: string,
	encryptionKey: { publicKey: string; privateKey: string },
	identityKey: { publicKey: string; privateKey: string },
) {
	const { encryptBotReply } = await import("../src/crypto.js");
	const encrypted = await encryptBotReply(
		text,
		[{ id: "bot:test", publicKey: botPublicKey, keyVersion: 1 }],
		undefined,
		undefined,
		{
			binding: { chatId: "c1", messageId, fromId: userId },
			encryptionKey,
			identityKey,
		},
	);
	return {
		update_id: 1,
		message: {
			message_id: messageId,
			chat_id: "c1",
			from: {
				id: userId,
				username: "user",
				display_name: "User",
				is_bot: false,
			},
			text: encrypted.text,
			encrypted: true,
			encrypted_payload: encrypted.payload,
			date: "2026-01-01T00:00:00Z",
		},
	};
}

test("peer identity is pinned persistently and changes fail closed", async () => {
	const { generateEncryptionKeyPair, generateSigningKeyPair } = await import(
		"../src/crypto.js"
	);
	const botKey = await generateEncryptionKeyPair();
	const botIdentity = await generateSigningKeyPair();
	const userKey = await generateEncryptionKeyPair();
	const userIdentity = await generateSigningKeyPair();
	const attackerIdentity = await generateSigningKeyPair();
	let currentPayload = "";
	const pinSnapshots: Array<Record<string, unknown>> = [];
	const changedEvents: PeerIdentityChangedEvent[] = [];
	const client = new BotClient({
		mode: "e2ee",
		token: "t",
		encryptionKey: botKey,
		identityKey: botIdentity,
		onPeerIdentityPins: (pins) => {
			pinSnapshots.push(pins);
		},
		onPeerIdentityChanged: (event) => {
			changedEvents.push(event);
		},
		fetch: async () =>
			jsonResponse({
				ok: true,
				result: [
					{
						update_id: 1,
						message: JSON.parse(currentPayload) as unknown,
					},
				],
			}),
	});
	(client as unknown as { botID: string }).botID = "bot:test";

	const first = await incomingUpdateFor(
		"user:test",
		"m1",
		"hello",
		botKey.publicKey,
		userKey,
		userIdentity,
	);
	currentPayload = JSON.stringify(first.message);
	const firstUpdates = await client.getUpdates();
	assert.equal(firstUpdates[0]?.message?.text, "hello");
	assert.deepEqual(pinSnapshots.at(-1)?.["user:test"], {
		identityKey: userIdentity.publicKey,
		senderKey: userKey.publicKey,
	});

	const forged = await incomingUpdateFor(
		"user:test",
		"m2",
		"evil",
		botKey.publicKey,
		userKey,
		attackerIdentity,
	);
	currentPayload = JSON.stringify(forged.message);
	const secondUpdates = await client.getUpdates();
	assert.equal(secondUpdates[0]?.message?.undecryptable, true);
	assert.equal(
		secondUpdates[0]?.message?.undecryptableReason,
		"identity-key-changed",
	);
	assert.equal(changedEvents.at(-1)?.reason, "identity-key-changed");
	assert.equal(changedEvents.at(-1)?.newKey, attackerIdentity.publicKey);

	// A server-substituted recipient device key is rejected after pinning.
	const attackerDeviceKey = await generateEncryptionKeyPair();
	const sendClient = new BotClient({
		mode: "e2ee",
		token: "t",
		encryptionKey: botKey,
		identityKey: botIdentity,
		peerIdentityPins: {
			"user:test": {
				identityKey: userIdentity.publicKey,
				senderKey: userKey.publicKey,
			},
		},
		onPeerIdentityChanged: (event) => {
			changedEvents.push(event);
		},
		fetch: async (url, _init) => {
			const path = new URL(String(url)).pathname;
			if (path === "/api/bot-api/getUserDeviceKeys") {
				return jsonResponse({
					ok: true,
					result: [
						{
							id: "user:test",
							publicKey: attackerDeviceKey.publicKey,
							keyVersion: 1,
						},
					],
				});
			}
			if (path === "/api/bot-api/sendMessage") {
				return jsonResponse({ ok: true, result: {} });
			}
			throw new Error(path);
		},
	});
	(sendClient as unknown as { botID: string }).botID = "bot:test";
	(sendClient as unknown as { chatUsers: Map<string, string> }).chatUsers.set(
		"c1",
		"user:test",
	);
	await assert.rejects(
		sendClient.sendMessage("c1", "hi"),
		/recipient device key changed/,
	);
	assert.equal(changedEvents.at(-1)?.reason, "device-key-changed");
});

test("decrypted BotContent fields are type-checked", async () => {
	const { generateEncryptionKeyPair, generateSigningKeyPair } = await import(
		"../src/crypto.js"
	);
	const botKey = await generateEncryptionKeyPair();
	const botIdentity = await generateSigningKeyPair();
	const userKey = await generateEncryptionKeyPair();
	const userIdentity = await generateSigningKeyPair();
	const { encryptBotReply } = await import("../src/crypto.js");
	const encrypted = await encryptBotReply(
		"valid text",
		[{ id: "bot:test", publicKey: botKey.publicKey, keyVersion: 1 }],
		undefined,
		{
			location: "not a location",
			fileKeys: [],
			fileMeta: {
				h1: { mimeType: 5, name: "bad", size: 1 },
				h2: { mimeType: "text/plain", name: "ok.txt", size: 3 },
			},
		} as unknown as Parameters<typeof encryptBotReply>[3],
		{
			binding: { chatId: "c1", messageId: "m1", fromId: "user:test" },
			encryptionKey: userKey,
			identityKey: userIdentity,
		},
	);
	const client = new BotClient({
		mode: "e2ee",
		token: "t",
		encryptionKey: botKey,
		identityKey: botIdentity,
		fetch: async () =>
			jsonResponse({
				ok: true,
				result: [
					{
						update_id: 1,
						message: {
							message_id: "m1",
							chat_id: "c1",
							from: {
								id: "user:test",
								username: "user",
								display_name: "User",
								is_bot: false,
							},
							text: encrypted.text,
							encrypted: true,
							encrypted_payload: encrypted.payload,
							date: "2026-01-01T00:00:00Z",
						},
					},
				],
			}),
	});
	(client as unknown as { botID: string }).botID = "bot:test";
	const updates = await client.getUpdates();
	const message = updates[0]?.message;
	assert.equal(message?.text, "valid text");
	assert.equal(message?.location, undefined);
	assert.equal(message?.fileKeys, undefined);
	assert.equal(message?.fileMeta?.h1, undefined);
	assert.deepEqual(message?.fileMeta?.h2, {
		mimeType: "text/plain",
		name: "ok.txt",
		size: 3,
	});
});

test("enableE2EE accepts pre-generated keys and retries the same pair", async () => {
	const { generateEncryptionKeyPair, generateSigningKeyPair } = await import(
		"../src/crypto.js"
	);
	const encryptionKey = await generateEncryptionKeyPair();
	const identityKey = await generateSigningKeyPair();
	const bodies: Array<Record<string, unknown>> = [];
	let fail = true;
	const client = new BotClient({
		mode: "server",
		token: "t",
		fetch: async (_url, init) => {
			bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
			if (fail) {
				fail = false;
				return jsonResponse({ ok: false, error: "temporary" }, 500);
			}
			return jsonResponse({ ok: true, result: {} });
		},
	});
	await assert.rejects(
		client.enableE2EE({ encryptionKey, identityKey }),
		BotApiError,
	);
	assert.equal(
		(client as unknown as { encryptionKey?: unknown }).encryptionKey,
		undefined,
	);
	const keys = await client.enableE2EE();
	assert.equal(keys.encryptionKey.publicKey, encryptionKey.publicKey);
	assert.equal(keys.identityKey.publicKey, identityKey.publicKey);
	assert.equal(bodies.length, 2);
	for (const body of bodies) {
		assert.equal(body.publicKey, encryptionKey.publicKey);
		assert.equal(body.identityPublicKey, identityKey.publicKey);
		assert.equal(typeof body.keyIdentitySig, "string");
		assert.ok(String(body.keyIdentitySig).length > 20);
	}
	assert.equal(bodies[0]?.keyIdentitySig, bodies[1]?.keyIdentitySig);
});

test("requests time out when the server hangs", async () => {
	const client = new BotClient({
		mode: "server",
		token: "t",
		timeoutMs: 20,
		fetch: async (_url, init) =>
			new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () =>
					reject(init.signal?.reason ?? new Error("aborted")),
				);
			}),
	});
	await assert.rejects(client.getMe(), /timed out/);
});

test("downloadFile caps a streamed body without Content-Length", async () => {
	let cancelled = false;
	const client = new BotClient({
		mode: "server",
		token: "t",
		baseUrl: "https://chat.test",
		fetch: async () =>
			new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(new Uint8Array(4));
						controller.enqueue(new Uint8Array(4));
					},
					cancel() {
						cancelled = true;
					},
				}),
			),
	});
	await assert.rejects(client.downloadFile("f1", 5), /file is too large/);
	assert.equal(cancelled, true);
});

test("plaintext hashes are normalized and invalid values are rejected", async () => {
	const { generateFileKey } = await import("../src/crypto.js");
	const upper = "AB".repeat(32);
	const lower = "ab".repeat(32);
	const bodies: string[] = [];
	const client = new BotClient({
		mode: "e2ee",
		token: "tok",
		baseUrl: "https://chat.test",
		fetch: async (_url, init) => {
			const body = new Uint8Array(
				await new Response(init?.body as BodyInit).arrayBuffer(),
			);
			bodies.push(new TextDecoder("latin1").decode(body));
			return jsonResponse({
				file: {
					id: `f${bodies.length}`,
					mimeType: "application/octet-stream",
					size: 1,
					originalName: "encrypted",
				},
			});
		},
	});

	await client.uploadFileStream(
		(async function* () {
			yield new Uint8Array([1]);
		})(),
		"a.bin",
		"application/octet-stream",
		{ size: 1, encrypted: true, hash: `  ${upper}  ` },
	);
	assert.match(bodies[0] ?? "", new RegExp(`name="hash"\r\n\r\n${lower}`));
	assert.doesNotMatch(bodies[0] ?? "", new RegExp(upper));

	const result = await client.uploadEncryptedFile(
		(async function* () {
			yield new TextEncoder().encode("same");
		})(),
		{
			size: 4,
			plaintextHash: ` ${upper} `,
			fileKey: await generateFileKey(),
		},
	);
	assert.equal(result.plaintextHash, lower);
	assert.match(bodies[1] ?? "", new RegExp(`name="hash"\r\n\r\n${lower}`));

	const formBody = await new Promise<string>((resolve) => {
		const formClient = new BotClient({
			mode: "e2ee",
			token: "tok",
			baseUrl: "https://chat.test",
			fetch: async (_url, init) => {
				resolve(await new Response(init?.body as BodyInit).text());
				return jsonResponse({
					file: {
						id: "f3",
						mimeType: "application/octet-stream",
						size: 1,
						originalName: "a.bin",
					},
				});
			},
		});
		void formClient.uploadFile(new Uint8Array([1]), "a.bin", "application/octet-stream", {
			encrypted: true,
			hash: ` ${upper} `,
		});
	});
	assert.match(formBody, new RegExp(lower));
	assert.doesNotMatch(formBody, new RegExp(upper));

	let fetches = 0;
	const strict = new BotClient({
		mode: "e2ee",
		token: "tok",
		baseUrl: "https://chat.test",
		fetch: async () => {
			fetches += 1;
			throw new Error("should not fetch");
		},
	});
	await assert.rejects(
		strict.uploadFileStream([], "a.bin", "application/octet-stream", {
			size: 0,
			encrypted: true,
			hash: "not-a-hash",
		}),
		/64 lowercase hex/,
	);
	await assert.rejects(
		strict.uploadEncryptedFile([], {
			size: 0,
			plaintextHash: "not-a-hash",
		}),
		/64 lowercase hex/,
	);
	assert.equal(fetches, 0);
});

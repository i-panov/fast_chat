import {
	type BotContent,
	type ByteSource,
	type CallbackBinding,
	type ChannelKey,
	type ChannelKeyRecord,
	type FileKey,
	type FileMeta,
	channelKeyBinding,
	channelKeyBindingSignature,
	chunkedCiphertextSize,
	decryptBotMessage,
	decryptCallbackData,
	type EncryptionKeyPair,
	encryptBotReply,
	encryptCallbackData,
	encryptChannelContent,
	encryptFileBytes,
	encryptFileChunks,
	generateChannelKey,
	generateEncryptionKeyPair,
	generateFileKey,
	generateSigningKeyPair,
	hashBytes,
	openChannelKey,
	SenderIdentityChangedError,
	sealChannelKey,
	signAccountKeyBinding,
} from "./crypto.js";

export interface BotUser {
	id: string;
	username: string;
	displayName: string;
	isBot: boolean;
	encryptionMode: "server" | "e2ee";
}

export interface InlineKeyboardButton {
	text: string;
	callbackData?: string;
	url?: string;
}

export interface InlineKeyboardMarkup {
	inlineKeyboard: InlineKeyboardButton[][];
}

export interface BotChatMember {
	id: string;
	role?: string;
	username?: string;
	displayName?: string;
	isBot?: boolean;
}

export interface BotChat {
	id: string;
	type: "private" | "channel";
	username: string;
	displayName: string;
	ownerId?: string;
	encryptionMode?: string;
	members?: BotChatMember[];
}

export interface BotFile {
	id: string;
	hash?: string;
	mimeType: string;
	size: number;
	originalName: string;
}

export interface BotLocation {
	lat: number;
	lng: number;
}

export interface BotMessage {
	messageId: string;
	chatId: string;
	from: BotUser;
	text: string;
	date: string;
	replyMarkup?: InlineKeyboardMarkup;
	encrypted?: boolean;
	encryptedPayload?: string;
	fileKeys?: Record<string, import("./crypto.js").FileKey>;
	fileMeta?: Record<string, import("./crypto.js").FileMeta>;
	files?: BotFile[];
	location?: BotLocation;
	undecryptable?: boolean;
	undecryptableReason?: string;
	/** Set when a plaintext message arrives in an E2EE chat (downgrade attempt). */
	unencrypted?: boolean;
}

export interface BotCallbackQuery {
	id: string;
	from: BotUser;
	messageId: string;
	chatId: string;
	data: string;
	undecryptable?: boolean;
	undecryptableReason?: string;
}

export interface BotUpdate {
	updateId: number;
	message?: BotMessage;
	callbackQuery?: BotCallbackQuery;
}

export interface BotFileInput {
	data: Uint8Array | ArrayBuffer | Blob;
	name: string;
	mimeType?: string;
}

export interface BotSendInput {
	text?: string;
	files?: BotFileInput[];
	location?: { lat: number; lng: number };
	replyMarkup?: InlineKeyboardMarkup;
}

export interface SendMessageOptions {
	replyMarkup?: InlineKeyboardMarkup;
	files?: string[];
	location?: { lat: number; lng: number };
	fileKeys?: Record<string, import("./crypto.js").FileKey>;
	fileMeta?: Record<string, import("./crypto.js").FileMeta>;
}

export interface ChannelMessageOptions {
	replyMarkup?: InlineKeyboardMarkup;
	files?: Array<BotFileInput | string>;
	fileKeys?: Record<string, import("./crypto.js").FileKey>;
	fileMeta?: Record<string, import("./crypto.js").FileMeta>;
}

export interface UploadFileStreamOptions {
	/** Exact plaintext/chunk count of the byte source, used for Content-Length. */
	size: number;
	encrypted?: boolean;
	hash?: string;
}

export interface EncryptedUploadOptions {
	fileKey?: import("./crypto.js").FileKey;
	/** Required for generic byte streams; computed by streaming from paths. */
	plaintextHash?: string;
	/** Required for generic byte streams; measured from paths. */
	size?: number;
}

export interface EncryptedUploadResult {
	file: BotFile;
	fileKey: import("./crypto.js").FileKey;
	plaintextHash: string;
}

export interface PeerIdentityPin {
	/** Ed25519 identity key observed in an authenticated v3 payload. */
	identityKey?: string;
	/** X25519 master/device key pinned on first contact. */
	senderKey?: string;
}

export interface PeerIdentityChangedEvent {
	userId: string;
	chatId?: string;
	messageId?: string;
	reason: "identity-key-changed" | "device-key-changed";
	previousKey: string;
	newKey: string;
}

export interface BotClientOptions {
	token: string;
	baseUrl?: string;
	fetch?: typeof fetch;
	encryptionKey?: EncryptionKeyPair;
	identityKey?: EncryptionKeyPair;
	initialOffset?: number;
	onOffset?: (offset: number) => void;
	mode?: "server" | "e2ee";
	/** Per-request timeout in milliseconds (default 30000). */
	timeoutMs?: number;
	/** Receives polling/handler transport errors; defaults to console.error. */
	onError?: (error: unknown) => void;
	/** Initial TOFU peer pins, keyed by peer user id. */
	peerIdentityPins?: Record<string, PeerIdentityPin>;
	/** Called whenever a peer pin is added or updated; persist the value here. */
	onPeerIdentityPins?: (
		pins: Record<string, PeerIdentityPin>,
	) => void | Promise<void>;
	/** Called when a peer identity or recipient device key changes. */
	onPeerIdentityChanged?: (
		event: PeerIdentityChangedEvent,
	) => void | Promise<void>;
}

export interface UserDeviceKey {
	id: string;
	publicKey: string;
	keyVersion?: number;
}

export interface ChannelUserDeviceKeys {
	userId: string;
	keys: UserDeviceKey[];
}

export interface BotE2EEKeys {
	encryptionKey: EncryptionKeyPair;
	identityKey: EncryptionKeyPair;
	/** @deprecated Compatibility alias for the encryption pair. */
	publicKey: string;
	/** @deprecated Compatibility alias for the encryption pair. */
	privateKey: string;
}

export class BotApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly code: number,
	) {
		super(message);
		this.name = "BotApiError";
	}
}

type Handler<T> = (value: T) => void | Promise<void>;

interface ApiEnvelope<T> {
	ok: boolean;
	result: T;
	error?: string;
	code?: string | number;
	error_code?: number;
	description?: string;
}

interface RawUser {
	id: string;
	username: string;
	display_name: string;
	is_bot?: boolean;
	encryption_mode?: "server" | "e2ee";
}

interface RawMessage {
	message_id: string;
	chat_id: string;
	from: RawUser;
	text: string;
	encrypted?: boolean;
	encrypted_payload?: string;
	files?: BotFile[];
	location?: BotLocation;
	date: string;
	reply_markup?: {
		inline_keyboard: Array<
			Array<{ text: string; callback_data?: string; url?: string }>
		>;
	};
}

interface RawUpdate {
	update_id: number;
	message?: RawMessage;
	callback_query?: {
		id: string;
		from: RawUser;
		message_id: string;
		chat_id: string;
		data: string;
	};
}

export class BotClient {
	private readonly token: string;
	private readonly baseUrl: string;
	private readonly fetchImpl: typeof fetch;
	private readonly messageHandlers: Handler<BotMessage>[] = [];
	private readonly callbackHandlers: Handler<BotCallbackQuery>[] = [];
	private running = false;
	private controller: AbortController | null = null;
	private offset: number;
	private encryptionKey?: EncryptionKeyPair;
	private pendingE2EEKeys?: BotE2EEKeys;
	private identityKey?: EncryptionKeyPair;
	private botID?: string;
	private mode?: "server" | "e2ee";
	private modeCheckedAt = 0;
	private readonly onOffset?: (offset: number) => void;
	private readonly timeoutMs: number;
	private readonly onError?: (error: unknown) => void;
	private readonly peerPins = new Map<string, PeerIdentityPin>();
	private readonly onPeerIdentityPins?: (
		pins: Record<string, PeerIdentityPin>,
	) => void | Promise<void>;
	private readonly onPeerIdentityChanged?: (
		event: PeerIdentityChangedEvent,
	) => void | Promise<void>;
	private chatUsers = new Map<string, string>();

	private callbackContexts = new Map<
		string,
		{ chatId: string; messageId: string; fromId: string }
	>();

	constructor(options: BotClientOptions) {
		this.token = options.token;
		this.baseUrl = (options.baseUrl ?? "http://localhost:8080").replace(/\/$/, "");
		this.fetchImpl = options.fetch ?? globalThis.fetch;
		this.encryptionKey = options.encryptionKey;
		this.identityKey = options.identityKey;
		this.offset = options.initialOffset ?? 0;
		this.onOffset = options.onOffset;
		this.mode = options.mode;
		if (options.mode !== undefined) this.modeCheckedAt = Date.now();
		const timeoutMs = options.timeoutMs ?? 30_000;
		if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
			throw new RangeError("timeoutMs must be a positive finite number");
		}
		this.timeoutMs = timeoutMs;
		this.onError = options.onError;
		this.onPeerIdentityPins = options.onPeerIdentityPins;
		this.onPeerIdentityChanged = options.onPeerIdentityChanged;
		for (const [userId, pin] of Object.entries(
			options.peerIdentityPins ?? {},
		)) {
			this.peerPins.set(userId, {
				identityKey: pin.identityKey,
				senderKey: pin.senderKey,
			});
		}
	}

	private reportError(error: unknown): void {
		if (this.onError !== undefined) {
			try {
				this.onError(error);
			} catch {
				// Error reporting must not break polling.
			}
			return;
		}
		console.error("[fastchat] error:", error);
	}

	private exportPins(): Record<string, PeerIdentityPin> {
		const out: Record<string, PeerIdentityPin> = {};
		for (const [userId, pin] of this.peerPins) {
			out[userId] = {
				...(pin.identityKey !== undefined
					? { identityKey: pin.identityKey }
					: {}),
				...(pin.senderKey !== undefined ? { senderKey: pin.senderKey } : {}),
			};
		}
		return out;
	}

	private async persistPins(): Promise<void> {
		if (this.onPeerIdentityPins === undefined) return;
		try {
			await this.onPeerIdentityPins(this.exportPins());
		} catch (error) {
			this.reportError(error);
		}
	}

	private async notifyIdentityChanged(
		event: PeerIdentityChangedEvent,
	): Promise<void> {
		if (this.onPeerIdentityChanged === undefined) return;
		try {
			await this.onPeerIdentityChanged(event);
		} catch (error) {
			this.reportError(error);
		}
	}

	private isE2EEActive(): boolean {
		return (
			this.mode === "e2ee" ||
			(this.mode === undefined && this.encryptionKey !== undefined)
		);
	}

	private async setPeerPin(
		userId: string,
		patch: Partial<PeerIdentityPin>,
	): Promise<void> {
		const current = this.peerPins.get(userId) ?? {};
		const next: PeerIdentityPin = {
			...current,
			...patch,
		};
		if (
			next.identityKey === current.identityKey &&
			next.senderKey === current.senderKey
		) {
			return;
		}
		this.peerPins.set(userId, next);
		await this.persistPins();
	}

	private async validateRecipientDevices(
		userId: string,
		devices: UserDeviceKey[],
		context: { chatId?: string; messageId?: string } = {},
	): Promise<void> {
		if (devices.length === 0) return;
		const pin = this.peerPins.get(userId);
		if (pin?.senderKey !== undefined) {
			for (const device of devices) {
				if (!keysEqualStrings(device.publicKey, pin.senderKey)) {
					await this.notifyIdentityChanged({
						userId,
						chatId: context.chatId,
						messageId: context.messageId,
						reason: "device-key-changed",
						previousKey: pin.senderKey,
						newKey: device.publicKey,
					});
					throw new BotApiError(
						"recipient device key changed from the pinned key",
						0,
						0,
					);
				}
			}
			return;
		}
		const first = devices[0];
		if (first !== undefined) {
			await this.setPeerPin(userId, { senderKey: first.publicKey });
		}
	}

	onMessage(handler: Handler<BotMessage>): this {
		this.messageHandlers.push(handler);
		return this;
	}

	onCallbackQuery(handler: Handler<BotCallbackQuery>): this {
		this.callbackHandlers.push(handler);
		return this;
	}

	async getMe(): Promise<BotUser> {
		const user = toUser(await this.request<RawUser>("GET", "/api/bot-api/getMe"));
		this.mode = user.encryptionMode;
		this.botID = user.id;
		return user;
	}

	async setDisplayName(name: string): Promise<void> {
		await this.request("POST", "/api/bot-api/setDisplayName", { name });
	}

	async getUpdates(options?: {
		offset?: number;
		limit?: number;
		timeout?: number;
		signal?: AbortSignal;
	}): Promise<BotUpdate[]> {
		const raw = await this.request<RawUpdate[]>(
			"POST",
			"/api/bot-api/getUpdates",
			{
				offset: options?.offset ?? this.offset,
				limit: options?.limit ?? 100,
				timeout: options?.timeout ?? 25,
			},
			options?.signal,
			this.timeoutMs + (options?.timeout ?? 25) * 1000,
		);
		return Promise.all(raw.map((update) => this.toUpdate(update)));
	}

	private async botEncryptionKeys(binding: {
		chatId: string;
		messageId: string;
		fromId: string;
	}): Promise<{
		binding: { chatId: string; messageId: string; fromId: string };
		encryptionKey: EncryptionKeyPair;
		identityKey: EncryptionKeyPair;
	}> {
		if (this.encryptionKey === undefined || this.identityKey === undefined) {
			throw new BotApiError(
				"bot is in e2ee mode; encryption and identity keys are required",
				0,
				0,
			);
		}
		if (this.botID === undefined) {
			// The constructor may already know the mode from options and skip
			// getMe(); E2EE sending still needs the bot's own id.
			await this.getMe();
		}
		if (this.botID === undefined) {
			throw new BotApiError("bot identity is not loaded; call getMe() first", 0, 0);
		}
		return {
			binding: { ...binding, fromId: this.botID },
			encryptionKey: this.encryptionKey,
			identityKey: this.identityKey,
		};
	}

	private async requireMode(): Promise<"server" | "e2ee"> {
		if (this.mode === undefined || Date.now() - this.modeCheckedAt > 60_000) {
			await this.getMe();
		}
		return this.mode ?? "server";
	}

	private async rejectPlaintextE2EE(): Promise<void> {
		if (this.encryptionKey === undefined && (await this.requireMode()) === "e2ee") {
			throw new BotApiError("bot is in e2ee mode; an encryption key is required", 0, 0);
		}
	}

	async send(chatId: string, input: BotSendInput): Promise<BotMessage> {
		const mode = await this.requireMode();
		const files = input.files ?? [];
		const fileIDs: string[] = [];
		const fileKeys: Record<string, import("./crypto.js").FileKey> = {};
		const fileMeta: Record<string, import("./crypto.js").FileMeta> = {};
		for (const file of files) {
			const data = file.data instanceof Blob
				? new Uint8Array(await file.data.arrayBuffer())
				: file.data instanceof ArrayBuffer
					? new Uint8Array(file.data)
					: file.data;
			const mimeType = file.mimeType ?? "application/octet-stream";
			if (mode === "e2ee") {
				const hash = await hashBytes(data);
				const key = fileKeys[hash] ?? await generateFileKey();
				const ciphertext = await encryptFileBytes(data, key);
				const uploaded = await this.uploadFile(ciphertext, file.name, mimeType, {
					encrypted: true,
					hash,
				});
				fileIDs.push(uploaded.id);
				fileKeys[hash] = key;
				fileMeta[hash] = { mimeType, name: file.name, size: data.byteLength };
			} else {
				const uploaded = await this.uploadFile(data, file.name, mimeType);
				fileIDs.push(uploaded.id);
			}
		}
		return this.sendMessage(chatId, input.text ?? "", {
			files: fileIDs,
			location: input.location,
			fileKeys: mode === "e2ee" ? fileKeys : undefined,
			fileMeta: mode === "e2ee" ? fileMeta : undefined,
			replyMarkup: input.replyMarkup,
		});
	}

	async sendMessage(
		chatId: string,
		text: string,
		options?: SendMessageOptions,
	): Promise<BotMessage> {
		const e2ee = (await this.requireMode()) === "e2ee";
		if (e2ee) {
			if (this.encryptionKey === undefined) {
				throw new BotApiError("bot is in e2ee mode; an encryption key is required", 0, 0);
			}
			const userID = this.chatUsers.get(chatId);
			if (userID === undefined) {
				// Proactive messages carry no user context, so the device keys
				// to encrypt for are unknown. Keep the same error type as the
				// rest of the Bot API instead of a bare Error.
				throw new BotApiError(
					"cannot send an E2EE message before receiving a message from this chat",
					0,
					0,
				);
			}
			const messageId = randomMessageID();
			const devices = await this.getUserDeviceKeys(userID, {
				chatId,
				messageId,
			});
			const encrypted = await encryptBotReply(
				text,
				devices,
				await this.encryptedMarkup(options?.replyMarkup, {
					chatId,
					messageId,
				}),
				{
					location: options?.location,
					fileKeys: options?.fileKeys,
					fileMeta: options?.fileMeta,
				},
				await this.botEncryptionKeys({
					chatId,
					messageId,
					fromId: userID,
				}),
			);
			const raw = await this.request<RawMessage>(
				"POST",
				"/api/bot-api/sendMessage",
				{
					id: messageId,
					chat_id: chatId,
					text: encrypted.text,
					encrypted: true,
					encrypted_payload: encrypted.payload,
					files: options?.files?.map((id) => ({ id })),
				},
			);
			return { ...(await this.toMessage(raw, false)), text };
		}
		await this.rejectPlaintextE2EE();
		const raw = await this.request<RawMessage>(
			"POST",
			"/api/bot-api/sendMessage",
			{
				chat_id: chatId,
				text,
				files: options?.files?.map((id) => ({ id })),
				location: options?.location,
				reply_markup:
					options?.replyMarkup === undefined
						? undefined
						: {
								inline_keyboard: options.replyMarkup.inlineKeyboard.map((row) =>
									row.map((button) => ({
										text: button.text,
										callback_data: button.callbackData,
										url: button.url,
									})),
								),
							},
			},
		);
		return toMessage(raw);
	}

	async editMessageText(
		chatId: string,
		messageId: string,
		text: string,
		options?: SendMessageOptions,
	): Promise<BotMessage> {
		if (
			(options?.files?.length ?? 0) > 0 ||
			options?.location !== undefined ||
			options?.fileKeys !== undefined ||
			options?.fileMeta !== undefined
		) {
			throw new BotApiError("editMessageText does not support files or location", 0, 0);
		}
		const e2ee = (await this.requireMode()) === "e2ee";
		if (e2ee) {
			if (this.encryptionKey === undefined) {
				throw new BotApiError("bot is in e2ee mode; an encryption key is required", 0, 0);
			}
			const userID = this.chatUsers.get(chatId);
			if (userID === undefined) {
				try {
					return await this.editChannelMessage(chatId, messageId, text, options);
				} catch (err) {
					if (err instanceof BotApiError && err.message === "channel not found") {
						// Proactive messages carry no user context, so the device keys
						// to encrypt for are unknown. Keep the same error type as the
						// rest of the Bot API instead of a bare Error.
						throw new BotApiError(
							"cannot send an E2EE message before receiving a message from this chat",
							0,
							0,
						);
					}
					throw err;
				}
			}
			const devices = await this.getUserDeviceKeys(userID, {
				chatId,
				messageId,
			});
			const encrypted = await encryptBotReply(
				text,
				devices,
				await this.encryptedMarkup(options?.replyMarkup, {
					chatId,
					messageId,
				}),
				{
					location: options?.location,
					fileKeys: options?.fileKeys,
					fileMeta: options?.fileMeta,
				},
				await this.botEncryptionKeys({
					chatId,
					messageId,
					fromId: userID,
				}),
			);
			const raw = await this.request<RawMessage>(
				"POST",
				"/api/bot-api/editMessageText",
				{
					chat_id: chatId,
					message_id: messageId,
					text: encrypted.text,
					encrypted: true,
					encrypted_payload: encrypted.payload,
					files: options?.files?.map((id) => ({ id })),
				},
			);
			return { ...(await this.toMessage(raw, false)), text };
		}
		await this.rejectPlaintextE2EE();
		const raw = await this.request<RawMessage>(
			"POST",
			"/api/bot-api/editMessageText",
			{
				chat_id: chatId,
				message_id: messageId,
				text,
				reply_markup:
					options?.replyMarkup === undefined
						? undefined
						: {
								inline_keyboard: options.replyMarkup.inlineKeyboard.map((row) =>
									row.map((button) => ({
										text: button.text,
										callback_data: button.callbackData,
										url: button.url,
									})),
								),
							},
			},
		);
		return toMessage(raw);
	}

	async sendEncryptedFile(
		chatId: string,
		data: Uint8Array,
		filename: string,
		mimeType = "application/octet-stream",
		caption = "",
	): Promise<BotMessage> {
		if ((await this.requireMode()) !== "e2ee") {
			throw new BotApiError("sendEncryptedFile requires an e2ee bot", 0, 0);
		}
		return this.send(chatId, {
			text: caption,
			files: [{ data, name: filename, mimeType }],
		});
	}

	async deleteMessage(chatId: string, messageId: string): Promise<void> {
		await this.request("POST", "/api/bot-api/deleteMessage", {
			chat_id: chatId,
			message_id: messageId,
		});
	}


	async uploadFile(
		data: Uint8Array | ArrayBuffer | Blob,
		filename: string,
		mimeType = "application/octet-stream",
		options?: { encrypted?: boolean; hash?: string },
	): Promise<BotFile> {
		if (
			(await this.requireMode()) === "e2ee" &&
			options?.encrypted !== true
		) {
			throw new Error("encrypted upload is required in e2ee mode");
		}
		const hash = normalizePlaintextHash(options?.hash);
		if (options?.encrypted === true && hash === undefined) {
			throw new Error("plaintext hash is required for encrypted uploads");
		}
		const form = new FormData();
		const blob = data instanceof Blob ? data : new Blob([data as BlobPart], { type: mimeType });
		form.append("file", blob, filename);
		if (options?.encrypted === true) form.append("encrypted", "true");
		if (hash !== undefined) form.append("hash", hash);
		const timed = withRequestTimeout(this.timeoutMs);
		try {
			const response = await this.fetchImpl(`${this.baseUrl}/api/bot-api/uploadFile`, {
				method: "POST",
				headers: { Authorization: `Bearer ${this.token}` },
				body: form,
				signal: timed.signal,
			});
			if (!response.ok) throw new BotApiError(await response.text(), response.status, response.status);
			const result = (await response.json()) as { file: BotFile };
			return result.file;
		} finally {
			timed.cleanup();
		}
	}

	/**
	 * Upload a file from a byte-chunk stream without buffering it in memory.
	 *
	 * Node-only streaming path: `size` must be the exact number of bytes the
	 * source yields so the multipart request can carry Content-Length. Browser
	 * `fetch` cannot send a streaming request body with Content-Length; use
	 * `uploadFile` there. The source is consumed once; an early EOF or extra
	 * bytes reject the upload.
	 */
	async uploadFileStream(
		source: ByteSource,
		filename: string,
		mimeType = "application/octet-stream",
		options: UploadFileStreamOptions,
	): Promise<BotFile> {
		if (
			!Number.isSafeInteger(options.size) ||
			options.size < 0
		) {
			throw new RangeError("size must be a non-negative safe integer");
		}
		if (
			(await this.requireMode()) === "e2ee" &&
			options.encrypted !== true
		) {
			throw new Error("encrypted upload is required in e2ee mode");
		}
		const hash = normalizePlaintextHash(options.hash);
		if (options.encrypted === true && hash === undefined) {
			throw new Error("plaintext hash is required for encrypted uploads");
		}
		const safeName = sanitizeMultipartValue(filename);
		const safeMime =
			sanitizeMultipartValue(mimeType) || "application/octet-stream";
		const boundary = `----fastchat${globalThis.crypto.randomUUID().replace(/-/g, "")}`;
		const prefix = multipartEnvelopePrefix(
			boundary,
			safeName,
			safeMime,
		);
		const suffix = multipartEnvelopeSuffix(
			boundary,
			options.encrypted === true,
			hash,
		);
		const encoder = new TextEncoder();
		const prefixBytes = encoder.encode(prefix);
		const suffixBytes = encoder.encode(suffix);
		const contentLength = prefixBytes.length + options.size + suffixBytes.length;
		if (!Number.isSafeInteger(contentLength)) {
			throw new RangeError("upload is too large");
		}
		const iterable = (async function* () {
			yield prefixBytes;
			let sent = 0;
			for await (const value of source) {
				const chunk =
					value instanceof Uint8Array ? value : new Uint8Array(value);
				if (chunk.length === 0) continue;
				sent += chunk.length;
				if (sent > options.size) {
					throw new RangeError(
						`upload stream exceeded declared size ${options.size}`,
					);
				}
				yield chunk;
			}
			if (sent !== options.size) {
				throw new RangeError(
					`upload stream ended after ${sent} bytes, expected ${options.size}`,
				);
			}
			yield suffixBytes;
		})();
		const stream = readableStreamFrom(iterable);
		const timed = withRequestTimeout(this.timeoutMs);
		try {
			const init = {
				method: "POST",
				headers: {
					Authorization: `Bearer ${this.token}`,
					"Content-Type": `multipart/form-data; boundary=${boundary}`,
					"Content-Length": String(contentLength),
				},
				body: stream,
				duplex: "half",
				signal: timed.signal,
			} as RequestInit & { duplex: "half" };
			const response = await this.fetchImpl(
				`${this.baseUrl}/api/bot-api/uploadFile`,
				init,
			);
			if (!response.ok) {
				throw new BotApiError(
					await response.text(),
					response.status,
					response.status,
				);
			}
			const result = (await response.json()) as { file: BotFile };
			return result.file;
		} finally {
			timed.cleanup();
		}
	}

	/**
	 * Upload a plaintext file from a filesystem path in 1 MiB chunks without
	 * loading it into memory. Node-only (uses dynamic `node:` imports). The
	 * path is opened once; size is measured from the open descriptor and the
	 * file metadata is checked after streaming to detect concurrent changes.
	 */
	async uploadFilePath(
		path: string,
		filename?: string,
		mimeType?: string,
	): Promise<BotFile> {
		const handle = await openNodeFile(path);
		try {
			const snapshot = await nodeFileSnapshot(handle);
			const name = filename ?? nodeBasename(path);
			const mime = mimeType ?? guessMimeType(name);
			const file = await this.uploadFileStream(
				nodeFileChunks(handle, snapshot.size),
				name,
				mime,
				{ size: snapshot.size },
			);
			await assertNodeFileUnchanged(handle, snapshot.key);
			return file;
		} finally {
			await handle.close();
		}
	}

	/**
	 * Hash, chunk-encrypt (`FCFILE01`) and stream-upload a plaintext file or
	 * byte-chunk stream, returning the encrypted upload, its key and plaintext
	 * hash. Paths are opened once, hashed in 1 MiB blocks and encrypted while
	 * streaming, so only one chunk is held in memory. Generic byte streams
	 * must provide `plaintextHash` and `size` because both are needed before
	 * the multipart body starts.
	 */
	async uploadEncryptedFile(
		source: string | ByteSource,
		options?: EncryptedUploadOptions,
	): Promise<EncryptedUploadResult> {
		const suppliedHash = normalizePlaintextHash(options?.plaintextHash);
		if (typeof source === "string") {
			const handle = await openNodeFile(source);
			try {
				const snapshot = await nodeFileSnapshot(handle);
				if (
					options?.size !== undefined &&
					options.size !== snapshot.size
				) {
					throw new RangeError(
						`declared size ${options.size} does not match file size ${snapshot.size}`,
					);
				}
				const size = snapshot.size;
				let plaintextHash = suppliedHash;
				if (plaintextHash === undefined) {
					const { createHash } = await import("node:crypto");
					const hash = createHash("sha256");
					for await (const chunk of nodeFileChunks(handle, size)) {
						hash.update(chunk);
					}
					plaintextHash = hash.digest("hex");
				}
				await assertNodeFileUnchanged(handle, snapshot.key);
				const fileKey = options?.fileKey ?? (await generateFileKey());
				const file = await this.uploadFileStream(
					encryptFileChunks(nodeFileChunks(handle, size), fileKey),
					"encrypted",
					"application/octet-stream",
					{
						encrypted: true,
						hash: plaintextHash,
						size: chunkedCiphertextSize(size),
					},
				);
				await assertNodeFileUnchanged(handle, snapshot.key);
				return { file, fileKey, plaintextHash };
			} finally {
				await handle.close();
			}
		}
		if (suppliedHash === undefined) {
			throw new Error("plaintextHash is required for stream sources");
		}
		if (options === undefined) {
			throw new Error("size is required for stream sources");
		}
		if (options.size === undefined) {
			throw new Error("size is required for stream sources");
		}
		if (!Number.isSafeInteger(options.size) || options.size < 0) {
			throw new RangeError("size must be a non-negative safe integer");
		}
		const fileKey = options.fileKey ?? (await generateFileKey());
		const file = await this.uploadFileStream(
			encryptFileChunks(source, fileKey),
			"encrypted",
			"application/octet-stream",
			{
				encrypted: true,
				hash: suppliedHash,
				size: chunkedCiphertextSize(options.size),
			},
		);
		return { file, fileKey, plaintextHash: suppliedHash };
	}

	/**
	 * Download a file (ciphertext in e2ee mode) into memory.
	 *
	 * The response is buffered in RAM; large files must fit in memory. Pass
	 * `maxBytes` to reject responses larger than a limit (checked against
	 * Content-Length first when present, then after buffering). The Python SDK
	 * offers `download_file_to` for streaming downloads to disk.
	 */
	async downloadFile(fileId: string, maxBytes?: number): Promise<ArrayBuffer> {
		if (maxBytes !== undefined && (!Number.isFinite(maxBytes) || maxBytes < 0)) {
			throw new RangeError("maxBytes must be a non-negative finite number");
		}
		const timed = withRequestTimeout(this.timeoutMs);
		try {
			const response = await this.fetchImpl(
				`${this.baseUrl}/api/bot-api/files/${encodeURIComponent(fileId)}`,
				{
					headers: { Authorization: `Bearer ${this.token}` },
					signal: timed.signal,
				},
			);
			if (!response.ok) throw new BotApiError(await response.text(), response.status, response.status);
			const contentLength = Number(response.headers.get("content-length"));
			if (
				maxBytes !== undefined &&
				Number.isFinite(contentLength) &&
				contentLength > maxBytes
			) {
				await response.body?.cancel().catch(() => {});
				throw new BotApiError("file is too large", 0, 0);
			}
			if (maxBytes === undefined) {
				return await response.arrayBuffer();
			}
			const reader = response.body?.getReader();
			if (reader === undefined) {
				const body = await response.arrayBuffer();
				if (body.byteLength > maxBytes) {
					throw new BotApiError("file is too large", 0, 0);
				}
				return body;
			}
			const chunks: Uint8Array[] = [];
			let total = 0;
			let done = false;
			try {
				while (true) {
					const result = await reader.read();
					if (result.done) {
						done = true;
						break;
					}
					const value = result.value;
					if (value === undefined || value.length === 0) continue;
					total += value.length;
					if (total > maxBytes) {
						throw new BotApiError("file is too large", 0, 0);
					}
					chunks.push(value);
				}
			} finally {
				if (!done) await reader.cancel().catch(() => {});
			}
			const out = new Uint8Array(total);
			let offset = 0;
			for (const chunk of chunks) {
				out.set(chunk, offset);
				offset += chunk.length;
			}
			return out.buffer;
		} finally {
			timed.cleanup();
		}
	}

	/**
	 * Download a file (ciphertext in e2ee mode) to a filesystem path without
	 * buffering it in memory. Node-only (uses dynamic `node:` imports). The
	 * data is written to a temporary file next to the destination and renamed
	 * into place only after a complete, within-limit download; on any error
	 * the temporary file is removed. Returns the number of bytes written.
	 * Rejects when the response bytes exceed `maxBytes`.
	 */
	async downloadFileTo(
		fileId: string,
		destination: string,
		maxBytes?: number,
	): Promise<number> {
		if (
			maxBytes !== undefined &&
			(!Number.isFinite(maxBytes) || maxBytes < 0)
		) {
			throw new RangeError("maxBytes must be a non-negative finite number");
		}
		const pathModule = await import("node:path");
		const { open, rename, unlink } = await import("node:fs/promises");
		const timed = withRequestTimeout(this.timeoutMs);
		try {
			const response = await this.fetchImpl(
				`${this.baseUrl}/api/bot-api/files/${encodeURIComponent(fileId)}`,
				{
					headers: { Authorization: `Bearer ${this.token}` },
					signal: timed.signal,
				},
			);
			if (!response.ok) {
				throw new BotApiError(
					await response.text(),
					response.status,
					response.status,
				);
			}
			const contentLength = Number(response.headers.get("content-length"));
			if (
				maxBytes !== undefined &&
				Number.isFinite(contentLength) &&
				contentLength > maxBytes
			) {
				await response.body?.cancel().catch(() => {});
				throw new BotApiError("file is too large", 0, 0);
			}
			const reader = response.body?.getReader();
			if (reader === undefined) {
				throw new BotApiError("download response has no body", 0, 0);
			}
			const directory = pathModule.dirname(destination);
			const tempPath = pathModule.join(
				directory,
				`.${pathModule.basename(destination)}.${globalThis.crypto.randomUUID()}.part`,
			);
			let handle: Awaited<ReturnType<typeof open>> | undefined;
			let written = 0;
			let renamed = false;
			let readerDone = false;
			try {
				handle = await open(tempPath, "wx");
				while (true) {
					const { done, value } = await reader.read();
					if (done) {
						readerDone = true;
						break;
					}
					if (value === undefined || value.length === 0) continue;
					written += value.length;
					if (maxBytes !== undefined && written > maxBytes) {
						throw new BotApiError("file is too large", 0, 0);
					}
					let offset = 0;
					while (offset < value.length) {
						const { bytesWritten } = await handle.write(
							value,
							offset,
							value.length - offset,
						);
						if (bytesWritten <= 0) {
							throw new Error("failed to write download");
						}
						offset += bytesWritten;
					}
				}
				await handle.close();
				handle = undefined;
				await rename(tempPath, destination);
				renamed = true;
				return written;
			} finally {
				if (!readerDone) {
					await reader.cancel().catch(() => {});
				}
				if (handle !== undefined) {
					await handle.close().catch(() => {});
				}
				if (!renamed) {
					await unlink(tempPath).catch(() => {});
				}
			}
		} finally {
			timed.cleanup();
		}
	}

	async sendFile(
		chatId: string,
		file: string | BotFileInput,
		caption?: string,
	): Promise<BotMessage> {
		if (typeof file !== "string") {
			return this.send(chatId, { text: caption ?? "", files: [file] });
		}
		if ((await this.requireMode()) === "e2ee") {
			throw new Error("sendFile requires raw file data in e2ee mode");
		}
		const raw = await this.request<RawMessage>(
			"POST",
			"/api/bot-api/sendFile",
			{ chat_id: chatId, file_id: file, caption },
		);
		return toMessage(raw);
	}

	async sendLocation(
		chatId: string,
		latitude: number,
		longitude: number,
	): Promise<BotMessage> {
		return this.send(chatId, { text: "", location: { lat: latitude, lng: longitude } });
	}

	async getChat(chatId: string): Promise<BotChat> {
		return this.request<BotChat>("POST", "/api/bot-api/getChat", {
			chat_id: chatId,
		});
	}

	async getMyChannels(): Promise<BotChat[]> {
		const res = await this.request<BotChat[] | { result: BotChat[] }>(
			"GET",
			"/api/bot-api/getMyChannels",
		);
		if (Array.isArray(res)) return res;
		return res.result ?? [];
	}

	async getChannelKeys(chatId: string): Promise<ChannelKeyRecord[]> {
		const raw = await this.request<ChannelKeyRecord[]>(
			"POST",
			"/api/bot-api/getChannelKeys",
			{ chatId },
		);
		return Array.isArray(raw) ? raw : [];
	}

	async getChannelDeviceKeys(
		chatId: string,
	): Promise<ChannelUserDeviceKeys[]> {
		type RawChannelKeys = {
			userId: string;
			keys: Array<{ id: string; publicKey: string; keyVersion?: number }>;
		};
		const raw = await this.request<RawChannelKeys[]>(
			"POST",
			"/api/bot-api/getChannelDeviceKeys",
			{ chatId },
		);
		if (!Array.isArray(raw)) return [];
		return raw.map((item) => ({
			userId: item.userId,
			keys: (item.keys ?? [])
				.filter((key) => key.id !== "" && key.publicKey !== "")
				.map((key) => ({
					id: key.id,
					publicKey: key.publicKey,
					keyVersion: key.keyVersion ?? 1,
				})),
		}));
	}

	private async ensureChannelKey(
		chatId: string,
		chat: BotChat,
		adminDevices: Map<string, UserDeviceKey>,
	): Promise<{ key: ChannelKey; version: number }> {
		if (this.encryptionKey === undefined || this.identityKey === undefined) {
			throw new BotApiError(
				"bot is in e2ee mode; encryption and identity keys are required",
				0,
				0,
			);
		}
		if (this.botID === undefined) await this.getMe();
		if (this.botID === undefined) {
			throw new BotApiError("bot identity is not loaded; call getMe() first", 0, 0);
		}
		const adminIds = new Set<string>();
		if (chat.ownerId !== undefined && chat.ownerId !== "") {
			adminIds.add(chat.ownerId);
		}
		for (const member of chat.members ?? []) {
			if (member.role === "owner" || member.role === "admin") {
				adminIds.add(member.id);
			}
		}
		const sortedAdmins = [...adminIds].sort();
		for (let attempt = 0; attempt < 3; attempt += 1) {
			const keys = await this.getChannelKeys(chatId);
			const latest = [...keys].sort((a, b) => a.version - b.version).at(-1);
			if (latest !== undefined) {
				const recipients = [
					...new Set((latest.envelopes ?? []).map((item) => item.keyId)),
				].sort();
				if (
					recipients.length === sortedAdmins.length &&
					recipients.every((id, index) => id === sortedAdmins[index])
				) {
					try {
						return {
							key: await openChannelKey(latest, this.botID, this.encryptionKey),
							version: latest.version,
						};
					} catch {
						// Rotate below.
					}
				}
			}
			const nextVersion = (latest?.version ?? 0) + 1;
			const key = await generateChannelKey();
			const envelopes = await sealChannelKey(key, [...adminDevices.values()]);
			const binding = channelKeyBinding(
				chatId,
				nextVersion,
				key.signPublicKey,
				key.boxPublicKey,
			);
			const identitySig = await channelKeyBindingSignature(
				this.identityKey,
				binding,
				this.encryptionKey.publicKey,
			);
			try {
				await this.request("PUT", "/api/bot-api/channel-key", {
					chatId,
					version: nextVersion,
					signPublicKey: key.signPublicKey,
					boxPublicKey: key.boxPublicKey,
					envelopes,
					publisherKey: this.encryptionKey.publicKey,
					publisherIdentityKey: this.identityKey.publicKey,
					publisherIdentitySig: identitySig,
				});
				return { key, version: nextVersion };
			} catch (err) {
				if (err instanceof BotApiError && err.status === 409) continue;
				throw err;
			}
		}
		throw new BotApiError("could not publish a channel key version", 0, 0);
	}

	private async prepareChannelFiles(
		mode: "server" | "e2ee",
		files: Array<BotFileInput | string> | undefined,
		fileKeys?: Record<string, import("./crypto.js").FileKey>,
		fileMeta?: Record<string, import("./crypto.js").FileMeta>,
	): Promise<{
		ids: string[];
		keys: Record<string, import("./crypto.js").FileKey>;
		meta: Record<string, import("./crypto.js").FileMeta>;
	}> {
		const ids: string[] = [];
		const keys: Record<string, import("./crypto.js").FileKey> = { ...(fileKeys ?? {}) };
		const meta: Record<string, import("./crypto.js").FileMeta> = { ...(fileMeta ?? {}) };
		for (const file of files ?? []) {
			if (typeof file === "string") {
				ids.push(file);
				continue;
			}
			const data = file.data instanceof Blob
				? new Uint8Array(await file.data.arrayBuffer())
				: file.data instanceof ArrayBuffer
					? new Uint8Array(file.data)
					: file.data;
			const mimeType = file.mimeType ?? "application/octet-stream";
			if (mode === "e2ee") {
				const hash = await hashBytes(data);
				const key = keys[hash] ?? await generateFileKey();
				const ciphertext = await encryptFileBytes(data, key);
				const uploaded = await this.uploadFile(
					ciphertext,
					"encrypted",
					"application/octet-stream",
					{ encrypted: true, hash },
				);
				ids.push(uploaded.id);
				keys[hash] = key;
				meta[hash] = { mimeType, name: file.name, size: data.byteLength };
			} else {
				const uploaded = await this.uploadFile(data, file.name, mimeType);
				ids.push(uploaded.id);
			}
		}
		return { ids, keys, meta };
	}

	private async encryptChannelPostMessage(
		chatId: string,
		messageId: string,
		text: string,
		replyMarkup: InlineKeyboardMarkup | undefined,
		fileKeys?: Record<string, import("./crypto.js").FileKey>,
		fileMeta?: Record<string, import("./crypto.js").FileMeta>,
	): Promise<{ text: string; payload: string }> {
		if (this.encryptionKey === undefined || this.identityKey === undefined) {
			throw new BotApiError(
				"bot is in e2ee mode; encryption and identity keys are required",
				0,
				0,
			);
		}
		if (this.botID === undefined) await this.getMe();
		if (this.botID === undefined) {
			throw new BotApiError("bot identity is not loaded; call getMe() first", 0, 0);
		}
		const botID = this.botID;
		const identityKey = this.identityKey;
		const channels = await this.getMyChannels();
		const chat = channels.find((item) => item.id === chatId);
		if (chat === undefined) throw new BotApiError("channel not found", 0, 0);
		const adminIds = new Set<string>();
		if (chat.ownerId !== undefined && chat.ownerId !== "") adminIds.add(chat.ownerId);
		for (const member of chat.members ?? []) {
			if (member.role === "owner" || member.role === "admin") adminIds.add(member.id);
		}
		const groups = await this.getChannelDeviceKeys(chatId);
		const allDevices: UserDeviceKey[] = [];
		const adminDevices = new Map<string, UserDeviceKey>();
		for (const group of groups) {
			for (const key of group.keys) {
				allDevices.push(key);
				if (adminIds.has(group.userId) && !adminDevices.has(group.userId)) {
					adminDevices.set(group.userId, key);
				}
			}
		}
		if (adminIds.has(botID)) {
			adminDevices.set(botID, {
				id: botID,
				publicKey: this.encryptionKey.publicKey,
				keyVersion: 1,
			});
		}
		for (const adminId of adminIds) {
			if (!adminDevices.has(adminId)) {
				throw new BotApiError(`missing channel admin device keys: ${adminId}`, 0, 0);
			}
		}
		if (allDevices.length === 0) {
			throw new BotApiError("channel has no subscriber keys", 0, 0);
		}
		const { key: channelKey, version } = await this.ensureChannelKey(
			chatId,
			chat,
			adminDevices,
		);
		const content: {
			text: string;
			replyMarkup?: { inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>> };
			fileKeys?: Record<string, import("./crypto.js").FileKey>;
			fileMeta?: Record<string, import("./crypto.js").FileMeta>;
		} = { text };
		if (fileKeys !== undefined) content.fileKeys = fileKeys;
		if (fileMeta !== undefined) content.fileMeta = fileMeta;
		if (replyMarkup !== undefined) {
			const markup = await this.encryptedMarkup(replyMarkup, {
				chatId,
				messageId,
			});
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
		}
		return encryptChannelContent(
			content,
			allDevices,
			{
				channelKey,
				channelKeyVersion: version,
				authorId: botID,
				identityKey,
				authorDevices: [...adminDevices.values()],
				binding: { chatId, messageId, fromId: botID },
			},
		);
	}

	async sendChannelMessage(
		chatId: string,
		text: string,
		options?: ChannelMessageOptions,
	): Promise<BotMessage> {
		const mode = await this.requireMode();
		const prepared = await this.prepareChannelFiles(
			mode,
			options?.files,
			options?.fileKeys,
			options?.fileMeta,
		);
		if (mode === "server") {
			return this.sendMessage(chatId, text, {
				replyMarkup: options?.replyMarkup,
				files: prepared.ids.length > 0 ? prepared.ids : undefined,
			});
		}
		const messageId = randomMessageID();
		const encrypted = await this.encryptChannelPostMessage(
			chatId,
			messageId,
			text,
			options?.replyMarkup,
			Object.keys(prepared.keys).length > 0 ? prepared.keys : undefined,
			Object.keys(prepared.meta).length > 0 ? prepared.meta : undefined,
		);
		const raw = await this.request<RawMessage>(
			"POST",
			"/api/bot-api/sendMessage",
			{
				id: messageId,
				chat_id: chatId,
				text: encrypted.text,
				encrypted: true,
				encrypted_payload: encrypted.payload,
				...(prepared.ids.length > 0
					? { files: prepared.ids.map((id) => ({ id })) }
					: {}),
			},
		);
		const message = await this.toMessage(raw, false);
		return {
			...message,
			text,
			fileKeys: prepared.keys,
			fileMeta: prepared.meta,
		};
	}

	async editChannelMessage(
		chatId: string,
		messageId: string,
		text: string,
		options?: { replyMarkup?: InlineKeyboardMarkup },
	): Promise<BotMessage> {
		const mode = await this.requireMode();
		if (mode === "server") {
			return this.editMessageText(chatId, messageId, text, options);
		}
		const encrypted = await this.encryptChannelPostMessage(
			chatId,
			messageId,
			text,
			options?.replyMarkup,
		);
		const raw = await this.request<RawMessage>(
			"POST",
			"/api/bot-api/editMessageText",
			{
				chat_id: chatId,
				message_id: messageId,
				text: encrypted.text,
				encrypted: true,
				encrypted_payload: encrypted.payload,
			},
		);
		return { ...(await this.toMessage(raw, false)), text };
	}

	async sendChatAction(chatId: string, action = "typing"): Promise<void> {
		await this.request("POST", "/api/bot-api/sendChatAction", {
			chat_id: chatId,
			action,
		});
	}

	async answerCallbackQuery(
		callbackQueryId: string,
		text?: string,
		showAlert = false,
	): Promise<void> {
		const mode = await this.requireMode();
		if (mode === "e2ee" && text !== undefined && text !== "") {
			const context = this.callbackContexts.get(callbackQueryId);
			if (context === undefined) throw new BotApiError("unknown callback user", 0, 0);
			const devices = await this.getUserDeviceKeys(context.fromId, {
				chatId: context.chatId,
				messageId: context.messageId,
			});
			const encrypted = await encryptBotReply(
				text,
				devices,
				undefined,
				undefined,
				await this.botEncryptionKeys({
					chatId: context.chatId,
					messageId: context.messageId,
					fromId: context.fromId,
				}),
			);
			await this.request("POST", "/api/bot-api/answerCallbackQuery", {
				callback_query_id: callbackQueryId,
				text: encrypted.text,
				show_alert: showAlert,
				encrypted: true,
				encrypted_payload: encrypted.payload,
			});
			return;
		}
		if (text !== undefined && text !== "") await this.rejectPlaintextE2EE();
		await this.request("POST", "/api/bot-api/answerCallbackQuery", {
			callback_query_id: callbackQueryId,
			text,
			show_alert: showAlert,
		});
	}

	async enableE2EE(options?: {
		encryptionKey?: EncryptionKeyPair;
		identityKey?: EncryptionKeyPair;
	}): Promise<BotE2EEKeys> {
		if (
			(options?.encryptionKey === undefined) !==
			(options?.identityKey === undefined)
		) {
			throw new BotApiError(
				"encryptionKey and identityKey must be provided together",
				0,
				0,
			);
		}
		if (
			options?.encryptionKey !== undefined &&
			options.identityKey !== undefined
		) {
			this.pendingE2EEKeys = {
				encryptionKey: options.encryptionKey,
				identityKey: options.identityKey,
				publicKey: options.encryptionKey.publicKey,
				privateKey: options.encryptionKey.privateKey,
			};
		}
		// Reuse keys from a previous attempt: if the PUT was applied but its
		// response was lost, regenerating would hit "identity already set".
		if (this.pendingE2EEKeys === undefined) {
			const encryptionKey = await generateEncryptionKeyPair();
			const identityKey = await generateSigningKeyPair();
			this.pendingE2EEKeys = {
				encryptionKey,
				identityKey,
				publicKey: encryptionKey.publicKey,
				privateKey: encryptionKey.privateKey,
			};
		}
		const keys = this.pendingE2EEKeys;
		const keyIdentitySig = await signAccountKeyBinding(
			keys.identityKey,
			keys.encryptionKey.publicKey,
			1,
		);
		await this.request("PUT", "/api/bot-api/encryption-key", {
			publicKey: keys.encryptionKey.publicKey,
			identityPublicKey: keys.identityKey.publicKey,
			keyIdentitySig,
		});
		// Apply the keys only after the server accepted the public halves; a
		// failed PUT keeps pendingE2EEKeys so a retry sends the same pair.
		this.encryptionKey = keys.encryptionKey;
		this.identityKey = keys.identityKey;
		this.pendingE2EEKeys = undefined;
		this.mode = "e2ee";
		return keys;
	}

	private async encryptedMarkup(
		markup: InlineKeyboardMarkup | undefined,
		binding?: CallbackBinding,
	): Promise<Array<Array<{ text: string; callbackData?: string; url?: string }>> | undefined> {
		if (markup === undefined || this.encryptionKey === undefined) return undefined;
		if (this.identityKey === undefined || binding === undefined) {
			throw new BotApiError(
				"authenticated callback data requires the bot identity key and message binding",
				0,
				0,
			);
		}
		const identityKey = this.identityKey;
		return Promise.all(
			markup.inlineKeyboard.map(async (row) =>
				Promise.all(
					row.map(async (button) => {
						const callbackData =
							button.callbackData === undefined
								? undefined
								: await encryptCallbackData(
										button.callbackData,
										this.encryptionKey?.publicKey ?? "",
										{ identityKey, binding },
									);
						if (callbackData !== undefined && callbackData.length > 256) {
							throw new BotApiError("encrypted callback data is too long", 0, 0);
						}
						return { text: button.text, callbackData, url: button.url };
					}),
				),
			),
		);
	}

	async getUserDeviceKeys(
		userID: string,
		context?: { chatId?: string; messageId?: string },
	): Promise<UserDeviceKey[]> {
		type RawDevice = { id: string; publicKey: string; keyVersion?: number };
		const result = await this.request<
			RawDevice[] | { devices: RawDevice[] }
		>("POST", "/api/bot-api/getUserDeviceKeys", { userId: userID });
		const devices = Array.isArray(result) ? result : result.devices;
		const mapped = devices.map((device) => ({
			id: device.id,
			publicKey: device.publicKey,
			keyVersion: device.keyVersion ?? 1,
		}));
		await this.validateRecipientDevices(userID, mapped, context ?? {});
		return mapped;
	}

	/** Starts the long-polling loop. Rejects only on unexpected errors. */
	async start(signal?: AbortSignal): Promise<void> {
		if (this.running) throw new Error("polling already started");
		this.running = true;
		this.controller = new AbortController();
		const abort = () => this.controller?.abort();
		signal?.addEventListener("abort", abort, { once: true });
		let backoff = 1000;
		let handlerFailures = 0;

		try {
			while (this.running) {
				try {
					const updates = await this.getUpdates({
						offset: this.offset,
						signal: this.controller.signal,
					});
					backoff = 1000;
					for (const update of updates) {
						try {
							if (update.message !== undefined) {
								for (const handler of this.messageHandlers) await handler(update.message);
							}
							if (update.callbackQuery !== undefined) {
								for (const handler of this.callbackHandlers) await handler(update.callbackQuery);
							}
						} catch (error) {
							if (!this.running) return;
							this.reportError(error);
							handlerFailures += 1;
							if (handlerFailures < 3) {
								await sleep(backoff, this.controller.signal);
								backoff = Math.min(backoff * 2, 30_000);
								break;
							}
							handlerFailures = 0;
						}
						handlerFailures = 0;
						this.offset = Math.max(this.offset, update.updateId + 1);
						this.onOffset?.(this.offset);
					}
				} catch (error) {
					if (!this.running || this.controller.signal.aborted) return;
					this.reportError(error);
					await sleep(backoff, this.controller.signal);
					backoff = Math.min(backoff * 2, 30_000);
				}
			}
		} finally {
			this.running = false;
			signal?.removeEventListener("abort", abort);
		}
	}

	stop(): void {
		this.running = false;
		this.controller?.abort();
	}

	private async toUpdate(raw: RawUpdate): Promise<BotUpdate> {
		let message: BotMessage | undefined;
		if (raw.message !== undefined) {
			message = await this.toMessage(raw.message);
		}
		let callbackQuery: BotCallbackQuery | undefined;
		if (raw.callback_query !== undefined) {
			let data = raw.callback_query.data;
			let undecryptable = false;
			let undecryptableReason: string | undefined;
			const e2ee = this.isE2EEActive();
			if (e2ee) {
				if (!data.startsWith("fcbenc:")) {
					undecryptable = true;
					undecryptableReason = "plaintext-callback";
				} else if (
					this.encryptionKey === undefined ||
					this.identityKey === undefined
				) {
					undecryptable = true;
					undecryptableReason = "missing-keys";
				} else {
					try {
						data = await decryptCallbackData(data, this.encryptionKey, {
							identityKey: this.identityKey,
							binding: {
								chatId: raw.callback_query.chat_id,
								messageId: raw.callback_query.message_id,
							},
							allowLegacy: false,
						});
					} catch {
						undecryptable = true;
						undecryptableReason = "decrypt-failed";
					}
				}
			} else if (data.startsWith("fcbenc:")) {
				undecryptable = true;
				undecryptableReason = "missing-keys";
			}
			callbackQuery = {
				id: raw.callback_query.id,
				from: toUser(raw.callback_query.from),
				messageId: raw.callback_query.message_id,
				chatId: raw.callback_query.chat_id,
				data,
				undecryptable,
				undecryptableReason,
			};
			this.callbackContexts.set(callbackQuery.id, {
				chatId: callbackQuery.chatId,
				messageId: callbackQuery.messageId,
				fromId: callbackQuery.from.id,
			});
			this.chatUsers.set(callbackQuery.chatId, callbackQuery.from.id);
		}
		return { updateId: raw.update_id, message, callbackQuery };
	}

	private async toMessage(raw: RawMessage, decrypt = true): Promise<BotMessage> {
		const base = toMessage(raw);
		if (decrypt && raw.encrypted !== true && this.isE2EEActive()) {
			base.unencrypted = true;
		}
		if (
			decrypt &&
			raw.encrypted === true &&
			(this.encryptionKey === undefined || raw.encrypted_payload === undefined)
		) {
			base.undecryptable = true;
			base.undecryptableReason = "missing-keys";
			base.text = "[encrypted message]";
		}
		if (decrypt && this.encryptionKey !== undefined && raw.encrypted === true && raw.encrypted_payload !== undefined) {
			const payloadKeys = extractPayloadKeys(raw.encrypted_payload);
			const pin = this.peerPins.get(raw.from.id);
			try {
				if (payloadKeys !== undefined && pin?.identityKey !== undefined) {
					if (!keysEqualStrings(pin.identityKey, payloadKeys.identityKey)) {
						await this.notifyIdentityChanged({
							userId: raw.from.id,
							chatId: raw.chat_id,
							messageId: raw.message_id,
							reason: "identity-key-changed",
							previousKey: pin.identityKey,
							newKey: payloadKeys.identityKey,
						});
						throw new SenderIdentityChangedError();
					}
				}
				const botID = this.botID ?? (await this.getMe()).id ?? "";
				const content = await decryptBotMessage(
					raw.text,
					raw.encrypted_payload,
					botID,
					this.encryptionKey,
					{
						chatId: raw.chat_id,
						messageId: raw.message_id,
						fromId: raw.from.id,
					},
					pin?.identityKey !== undefined
						? { pinnedIdentityKey: pin.identityKey }
						: undefined,
				);
				const sanitized = sanitizeBotContent(content);
				if (
					payloadKeys !== undefined &&
					raw.from.id !== botID &&
					!raw.from.is_bot
				) {
					await this.setPeerPin(raw.from.id, {
						identityKey: payloadKeys.identityKey,
						senderKey: payloadKeys.senderKey,
					});
				}
				base.text = sanitized.text;
				base.location = sanitized.location;
				base.fileKeys = sanitized.fileKeys;
				base.fileMeta = sanitized.fileMeta;
				base.files = (raw.files ?? [])
					.filter(
						(file) =>
							file.hash !== undefined &&
							sanitized.fileMeta !== undefined &&
							Object.hasOwn(sanitized.fileMeta, file.hash),
					)
					.map((file) => {
					const meta =
						file.hash !== undefined &&
						sanitized.fileMeta !== undefined &&
						Object.hasOwn(sanitized.fileMeta, file.hash)
							? sanitized.fileMeta[file.hash]
							: undefined;
					return meta === undefined
						? file
						: {
								...file,
								mimeType: meta.mimeType,
								originalName: meta.name,
								size: meta.size,
							};
				});
				const markup = content.replyMarkup;
				if (markup !== undefined && markup !== null && typeof markup === "object") {
					const rows = (markup as { inline_keyboard?: unknown }).inline_keyboard;
					if (Array.isArray(rows)) {
						base.replyMarkup = {
							inlineKeyboard: rows
								.filter(Array.isArray)
								.map((row) =>
									(row as Array<{ text?: unknown; callback_data?: unknown; url?: unknown }>)
										.filter((button) => typeof button?.text === "string")
										.map((button) => ({
											text: button.text as string,
											callbackData:
												typeof button.callback_data === "string"
													? button.callback_data
													: undefined,
											url: typeof button.url === "string" ? button.url : undefined,
										})),
								),
						};
					}
				}
			} catch (error) {
				base.undecryptable = true;
				base.undecryptableReason =
					error instanceof SenderIdentityChangedError
						? "identity-key-changed"
						: "decrypt-failed";
				base.text = "[encrypted message]";
			}
		}
		if (!base.from.isBot) this.chatUsers.set(base.chatId, base.from.id);
		return base;
	}

	private async request<T>(
		method: string,
		path: string,
		body?: unknown,
		signal?: AbortSignal,
		timeoutMs = this.timeoutMs,
	): Promise<T> {
		const timed = withRequestTimeout(timeoutMs, signal);
		try {
			const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
				method,
				headers: {
					Authorization: `Bearer ${this.token}`,
					"Content-Type": "application/json",
				},
				body: body === undefined ? undefined : JSON.stringify(body),
				signal: timed.signal,
			});
			let envelope: ApiEnvelope<T>;
			try {
				envelope = (await response.json()) as ApiEnvelope<T>;
			} catch {
				throw new BotApiError("invalid JSON response", response.status, response.status);
			}
			if (!response.ok || envelope.ok !== true) {
				throw new BotApiError(
					envelope.error ?? envelope.description ?? `HTTP ${response.status}`,
					response.status,
					envelope.error_code ?? response.status,
				);
			}
			return envelope.result;
		} finally {
			timed.cleanup();
		}
	}
}

function decodeKeyBytes(value: string): Uint8Array | undefined {
	try {
		let normalized = value.replace(/-/g, "+").replace(/_/g, "/");
		while (normalized.endsWith("=")) normalized = normalized.slice(0, -1);
		const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
		const binary = atob(padded);
		return Uint8Array.from(binary, (char) => char.charCodeAt(0));
	} catch {
		return undefined;
	}
}

function keysEqualStrings(left: string, right: string): boolean {
	const a = decodeKeyBytes(left);
	const b = decodeKeyBytes(right);
	if (a === undefined || b === undefined) return left === right;
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i += 1) {
		diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
	}
	return diff === 0;
}

function extractPayloadKeys(
	payloadJSON: string,
): { identityKey: string; senderKey: string } | undefined {
	try {
		const payload = JSON.parse(payloadJSON) as {
			identityKey?: unknown;
			senderKey?: unknown;
		};
		if (
			typeof payload?.identityKey === "string" &&
			typeof payload.senderKey === "string"
		) {
			return {
				identityKey: payload.identityKey,
				senderKey: payload.senderKey,
			};
		}
	} catch {
		// decryptBotMessage reports the parse failure.
	}
	return undefined;
}

function sanitizeBotContent(content: BotContent): {
	text: string;
	location?: BotLocation;
	fileKeys?: Record<string, FileKey>;
	fileMeta?: Record<string, FileMeta>;
} {
	if (content === null || typeof content !== "object") {
		throw new Error("invalid decrypted message content");
	}
	const out: {
		text: string;
		location?: BotLocation;
		fileKeys?: Record<string, FileKey>;
		fileMeta?: Record<string, FileMeta>;
	} = {
		text: typeof content.text === "string" ? content.text : "",
	};
	const location = content.location as unknown;
	if (typeof location === "object" && location !== null) {
		const lat = (location as { lat?: unknown }).lat;
		const lng = (location as { lng?: unknown }).lng;
		if (
			typeof lat === "number" &&
			typeof lng === "number" &&
			Number.isFinite(lat) &&
			Number.isFinite(lng) &&
			lat >= -90 &&
			lat <= 90 &&
			lng >= -180 &&
			lng <= 180
		) {
			out.location = { lat, lng };
		}
	}
	const fileKeys = content.fileKeys as unknown;
	if (typeof fileKeys === "object" && fileKeys !== null && !Array.isArray(fileKeys)) {
		const keys: Record<string, FileKey> = Object.create(null);
		for (const [key, value] of Object.entries(fileKeys)) {
			if (typeof value !== "object" || value === null) continue;
			const nonce = (value as { nonce?: unknown }).nonce;
			const rawKey = (value as { key?: unknown }).key;
			if (typeof nonce !== "string" || typeof rawKey !== "string") continue;
			keys[key] = { nonce, key: rawKey };
		}
		out.fileKeys = keys;
	}
	const fileMeta = content.fileMeta as unknown;
	if (typeof fileMeta === "object" && fileMeta !== null && !Array.isArray(fileMeta)) {
		const meta: Record<string, FileMeta> = Object.create(null);
		for (const [key, value] of Object.entries(fileMeta)) {
			if (typeof value !== "object" || value === null) continue;
			const mimeType = (value as { mimeType?: unknown }).mimeType;
			const name = (value as { name?: unknown }).name;
			const size = (value as { size?: unknown }).size;
			if (
				typeof mimeType !== "string" ||
				typeof name !== "string" ||
				typeof size !== "number" ||
				!Number.isFinite(size) ||
				size < 0
			) {
				continue;
			}
			meta[key] = { mimeType, name, size };
		}
		out.fileMeta = meta;
	}
	return out;
}

function withRequestTimeout(
	timeoutMs: number,
	external?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const onAbort = () => controller.abort(external?.reason);
	if (external !== undefined) {
		if (external.aborted) controller.abort(external.reason);
		else external.addEventListener("abort", onAbort, { once: true });
	}
	if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
		timer = setTimeout(
			() => controller.abort(new Error("request timed out")),
			timeoutMs,
		);
		(timer as { unref?: () => void }).unref?.();
	}
	return {
		signal: controller.signal,
		cleanup: () => {
			if (timer !== undefined) clearTimeout(timer);
			external?.removeEventListener("abort", onAbort);
		},
	};
}

function normalizePlaintextHash(value: string | undefined): string | undefined {
	if (value === undefined) return undefined;
	const normalized = value.trim().toLowerCase();
	if (normalized === "") return undefined;
	if (!/^[0-9a-f]{64}$/.test(normalized)) {
		throw new RangeError(
			"plaintext hash must be 64 lowercase hex characters",
		);
	}
	return normalized;
}

function sanitizeMultipartValue(value: string): string {
	// Header values cannot carry CR/LF or an unescaped quote in the filename
	// parameter. Strip them instead of letting a caller inject extra parts.
	return value.replace(/["\r\n]/g, "");
}

function guessMimeType(name: string): string {
	const lower = name.toLowerCase();
	if (lower.endsWith(".txt") || lower.endsWith(".log")) return "text/plain";
	if (lower.endsWith(".json")) return "application/json";
	if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) {
		return "application/gzip";
	}
	if (lower.endsWith(".gz")) return "application/gzip";
	if (lower.endsWith(".zip")) return "application/zip";
	if (lower.endsWith(".png")) return "image/png";
	if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
	if (lower.endsWith(".pdf")) return "application/pdf";
	return "application/octet-stream";
}

function multipartEnvelopePrefix(
	boundary: string,
	safeName: string,
	safeMime: string,
): string {
	return (
		`--${boundary}\r\n` +
		`Content-Disposition: form-data; name="file"; filename="${safeName}"\r\n` +
		`Content-Type: ${safeMime}\r\n\r\n`
	);
}

function multipartEnvelopeSuffix(
	boundary: string,
	encrypted: boolean,
	hash: string | undefined,
): string {
	let extra = "";
	if (encrypted) {
		extra +=
			`--${boundary}\r\n` +
			'Content-Disposition: form-data; name="encrypted"\r\n\r\n' +
			"true\r\n";
	}
	if (hash !== undefined && hash !== "") {
		const safeHash = sanitizeMultipartValue(hash);
		extra +=
			`--${boundary}\r\n` +
			'Content-Disposition: form-data; name="hash"\r\n\r\n' +
			`${safeHash}\r\n`;
	}
	return `\r\n${extra}--${boundary}--\r\n`;
}

function readableStreamFrom(
	iterable: AsyncIterable<Uint8Array>,
): ReadableStream<Uint8Array> {
	const iterator = iterable[Symbol.asyncIterator]();
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const result = await iterator.next();
				if (result.done === true) {
					controller.close();
					return;
				}
				controller.enqueue(result.value);
			} catch (error) {
				controller.error(error);
			}
		},
		async cancel() {
			await iterator.return?.();
		},
	});
}

interface NodeFileHandle {
	stat(options: { bigint: true }): Promise<{
		dev: bigint;
		ino: bigint;
		size: bigint;
		mtimeNs: bigint;
		ctimeNs: bigint;
	}>;
	read(
		buffer: Uint8Array,
		offset: number,
		length: number,
		position: number | null,
	): Promise<{ bytesRead: number }>;
	close(): Promise<void>;
}

async function openNodeFile(path: string): Promise<NodeFileHandle> {
	const { open } = await import("node:fs/promises");
	return (await open(path, "r")) as unknown as NodeFileHandle;
}

interface NodeFileSnapshot {
	size: number;
	key: string;
}

async function nodeFileSnapshot(
	handle: NodeFileHandle,
): Promise<NodeFileSnapshot> {
	const stat = await handle.stat({ bigint: true });
	if (stat.size > BigInt(Number.MAX_SAFE_INTEGER)) {
		throw new RangeError("file is too large for JavaScript streaming");
	}
	return {
		size: Number(stat.size),
		key: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`,
	};
}

async function assertNodeFileUnchanged(
	handle: NodeFileHandle,
	expectedKey: string,
): Promise<void> {
	const stat = await handle.stat({ bigint: true });
	const key = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
	if (key !== expectedKey) {
		throw new Error("source changed during upload");
	}
}

async function* nodeFileChunks(
	handle: NodeFileHandle,
	size: number,
): AsyncGenerator<Uint8Array> {
	const buffer = new Uint8Array(1024 * 1024);
	let position = 0;
	while (position < size) {
		const want = Math.min(buffer.length, size - position);
		const { bytesRead } = await handle.read(
			buffer,
			0,
			want,
			position,
		);
		if (bytesRead <= 0) {
			throw new Error("unexpected end of file while reading source");
		}
		const chunk = new Uint8Array(bytesRead);
		chunk.set(buffer.subarray(0, bytesRead));
		yield chunk;
		position += bytesRead;
	}
}

function nodeBasename(path: string): string {
	// Works for POSIX and Windows separators without importing node:path in
	// the shared helper (the caller is Node-only anyway, but uploadFilePath
	// resolves the filename before opening the handle).
	const parts = path.split(/[\\/]/);
	return parts[parts.length - 1] ?? "file";
}

function randomMessageID(): string {
	return globalThis.crypto.randomUUID().replace(/-/g, "");
}

function toUser(raw: RawUser): BotUser {
	return {
		id: raw.id,
		username: raw.username,
		displayName: raw.display_name,
		isBot: raw.is_bot ?? false,
		encryptionMode: raw.encryption_mode ?? "server",
	};
}

function toMessage(raw: RawMessage): BotMessage {
	return {
		messageId: raw.message_id,
		chatId: raw.chat_id,
		from: toUser(raw.from),
		text: raw.text,
		encrypted: raw.encrypted,
		encryptedPayload: raw.encrypted_payload,
		files: raw.files,
		location: raw.location,
		date: raw.date,
		replyMarkup:
			raw.reply_markup === undefined
				? undefined
				: {
						inlineKeyboard: raw.reply_markup.inline_keyboard.map((row) =>
							row.map((button) => ({
								text: button.text,
								callbackData: button.callback_data,
								url: button.url,
							})),
						),
					},
	};
}


function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal?.aborted === true) {
			resolve();
			return;
		}
		let settled = false;
		const finish = () => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			resolve();
		};
		const timer = setTimeout(finish, ms);
		const onAbort = () => finish();
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

export type {
	BotContent,
	ByteSource,
	CallbackBinding,
	ChannelKey,
	ChannelKeyRecord,
	ChannelPostEnvelope,EncryptionKeyPair, 
	FileKey,
	FileMeta
} from "./crypto.js";
export {
	channelKeyBinding,
	channelKeyBindingSignature,
	chunkedCiphertextSize,
	decryptBotMessage,
	decryptCallbackData,
	decryptChannelContent,
	decryptFileBytes,
	decryptFileChunks,
	encryptBotReply,
	encryptCallbackData,
	encryptChannelContent,
	encryptFileBytes,
	encryptFileChunks,
	generateChannelKey,
	generateEncryptionKeyPair,
	generateFileKey,
	generateSigningKeyPair,
	hashBytes,
	MAX_LEGACY_FILE_BYTES,
	openChannelKey,
	SenderIdentityChangedError,
	sealChannelKey,
	verifyChannelKeyRecord,
} from "./crypto.js";

/* eslint-disable max-lines -- the plaintext bot and encrypted paths share the same send/edit pipeline. */
import { useCallback } from "react";
import { chatsRepo } from "../db/chatsRepo.ts";
import { getActiveAccountKey } from "../db/init.ts";
import { messagesRepo } from "../db/messagesRepo.ts";
import type { StoredMessage, StoredThreadMessage } from "../db/schema.ts";
import { threadMessagesRepo } from "../db/threadMessagesRepo.ts";
import { threadsRepo } from "../db/threadsRepo.ts";
import {
	buildFileMaps,
	dropPreparedBlobs,
	type EncryptResult,
	encryptForChat,
	type PreparedFile,
	prepareFiles,
} from "../e2ee/chat-encrypt.ts";
import type { FileMeta } from "../e2ee/crypto.ts";
import type { FileKey } from "../e2ee/file-crypto.ts";
import {
	cacheDecryptedFile,
	decryptedHashCacheKey,
	rememberDecryptedUrl,
} from "../e2ee/fileCache.ts";
import { getMyKeyPair } from "../e2ee/keys.ts";
import { recoverKeptFileKeys } from "../e2ee/message.ts";
import { outbox } from "../sync/outbox.ts";
import { scheduleSync } from "../sync/syncEngine.ts";
import type {
	FileInfo,
	Location,
	Message,
	MessageStatus,
	PendingFile,
} from "../types/api.ts";
import { useAuth } from "./useAuth";

interface UseMessageSenderParams {
	token?: string;
}

interface SendMessageParams {
	chatId: string;
	text: string;
	pendingFiles?: PendingFile[];
	location?: Location;
	replyToId?: string;
	threadId?: string;
}

interface EditMessageParams {
	chatId: string;
	messageId: string;
	text: string;
	pendingFiles?: PendingFile[];
	location?: Location | null;
	clearLocation?: boolean;
	filesToRemove?: string[];
	threadId?: string;
}

interface UseMessageSenderReturn {
	// send/edit resolve to true when the op was enqueued and false when
	// encryption was skipped (e.g. missing keys). They throw only when
	// encryption itself fails, so the submit form can keep the draft.
	sendMessage: (params: SendMessageParams) => Promise<boolean>;
	editMessage: (params: EditMessageParams) => Promise<boolean>;
	deleteMessage: (
		chatId: string,
		messageId: string,
		threadId?: string,
	) => Promise<void>;
	retryMessage: (
		chatId: string,
		messageId: string,
		threadId?: string,
	) => Promise<void>;
	cancelSendMessage: (
		chatId: string,
		messageId: string,
		threadId?: string,
	) => Promise<void>;
}

function genId(): string {
	return crypto.randomUUID();
}

function statusForEdit(current: MessageStatus): MessageStatus {
	return current === "failed" ? "queued" : current;
}

function buildStoredFile(pf: PendingFile): FileInfo {
	return {
		id: pf.id,
		originalName: pf.originalName,
		size: pf.size,
		mimeType: pf.mimeType,
		fileType: pf.fileType,
		url: pf.blobUrl,
	};
}

// SEED_PREVIEW_MAX_BYTES bounds the plaintext the sender writes into the
// attachment cache. Photos sit far below it, while a long video would only
// duplicate bytes the streaming player never reads from this cache.
const SEED_PREVIEW_MAX_BYTES = 16 * 1024 * 1024;

// seedDecryptedPreviews caches the plaintext of the files being sent under
// their content hash. The server copy of the message carries a different URL
// for the same bytes, so without this entry the bubble downloads and decrypts
// the file the user has just uploaded: the attachment visibly loads twice.
// A cache failure must never fail the send; the download path still works.
async function seedDecryptedPreviews(
	pending: PendingFile[],
	prepared: PreparedFile[],
	fileKeys: Record<string, FileKey>,
): Promise<void> {
	const accountKey = getActiveAccountKey();
	for (const [index, file] of pending.entries()) {
		const hash = prepared[index]?.plaintextHash;
		if (hash === undefined || file.size > SEED_PREVIEW_MAX_BYTES) continue;
		const fileKey = fileKeys[hash];
		if (fileKey === undefined) continue;
		const cacheKey = decryptedHashCacheKey(hash, fileKey);
		// The URL first: the bubble that renders the server copy then shows
		// the same bytes in the same frame, with no spinner in between.
		rememberDecryptedUrl(cacheKey, file.file);
		try {
			await cacheDecryptedFile(cacheKey, file.file, accountKey);
		} catch {
			// A full or blocked IndexedDB keeps the old behaviour: the
			// attachment is downloaded once the row arrives.
		}
	}
}

interface SenderDeps {
	user: { id: string; nick: string } | null;
	prepareFiles: (
		pending: PendingFile[],
		token: string | undefined,
	) => Promise<PreparedFile[]>;
	encryptForChat: (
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
	) => Promise<EncryptResult | null>;
	token: string | undefined;
}

// encryptContentOrCleanup encrypts via deps and, when encryption throws,
// drops the staged blobs before rethrowing so failures leave no orphans.
async function encryptContentOrCleanup(request: {
	deps: SenderDeps;
	prepared: PreparedFile[];
	token: string | undefined;
	chatId: string;
	content: { text: string; location?: Location };
	fileKeys: Record<string, FileKey>;
	fileMeta?: Record<string, FileMeta>;
	binding?: {
		messageId: string;
		fromId: string;
		threadId?: string;
	};
}): Promise<EncryptResult | null> {
	try {
		return await request.deps.encryptForChat(
			request.token,
			request.chatId,
			request.content,
			request.fileKeys,
			request.fileMeta,
			request.binding,
		);
	} catch (err) {
		await dropPreparedBlobs(request.prepared);
		throw err;
	}
}

async function doSendMessage(
	params: SendMessageParams,
	deps: SenderDeps,
): Promise<boolean> {
	const {
		chatId,
		text,
		pendingFiles,
		location,
		replyToId,
		threadId: inThreadId,
	} = params;
	const { user, token } = deps;
	if (user === null) return false;
	const chat = await chatsRepo.getById(chatId);

	if (
		chat?.isBotChat === true &&
		chat.botEncryptionMode !== "server" &&
		chat.botEncryptionMode !== "e2ee"
	) {
		// Fail closed: a bot chat with an unknown mode must not silently
		// downgrade to plaintext.
		return false;
	}
	if (chat?.isBotChat === true && chat.botEncryptionMode === "server") {
		// Plaintext bot chats: files stay plaintext too, because the bot
		// protocol has no encrypted file transport.
		const forcedFiles = (pendingFiles ?? []).map((file) => ({
			...file,
			encrypted: false,
		}));
		const prepared = await deps.prepareFiles(forcedFiles, token);
		const fileInfos = forcedFiles.map(buildStoredFile);
		const { fileHashes, uploadClientIds } = buildFileMaps(prepared);
		const botMsgId = genId();
		const botNow = new Date().toISOString();
		const stored: Message = {
			id: botMsgId,
			chatId,
			fromId: user.id,
			fromNick: user.nick,
			text,
			encrypted: false,
			createdAt: botNow,
			files: fileInfos.length > 0 ? fileInfos : undefined,
			location,
		};
		if (inThreadId === undefined) {
			await messagesRepo.upsert(stored, "queued");
		} else {
			await threadMessagesRepo.upsert(stored, inThreadId, "queued");
			await threadsRepo.bumpMessageCount(inThreadId, 1);
		}
		await outbox.enqueue({
			kind: "send",
			opId: genId(),
			chatId,
			msgId: botMsgId,
			text,
			encrypted: false,
			replyToId,
			pendingFileClientIds: uploadClientIds,
			fileHashes,
			location,
			createdAt: botNow,
			attempts: 0,
			threadId: inThreadId,
		});
		scheduleSync();
		return true;
	}

	const msgId = genId();
	const now = new Date().toISOString();

	// Prepare files: skip upload for files already on server (by hash).
	// Keys are indexed by plaintext hash (not file ID) because the server
	// assigns different IDs to the same content on each side.
	const prepared = await deps.prepareFiles(pendingFiles ?? [], token);
	const fileInfos: FileInfo[] = (pendingFiles ?? []).map((file, index) => ({
		...buildStoredFile(file),
		hash: prepared[index]?.plaintextHash,
	}));
	const { fileKeys, fileMeta, fileHashes, uploadClientIds } =
		buildFileMaps(prepared);

	await seedDecryptedPreviews(pendingFiles ?? [], prepared, fileKeys);

	const encrypted = await encryptContentOrCleanup({
		deps,
		prepared,
		token,
		chatId,
		content: { text, location },
		fileKeys,
		fileMeta,
		binding: {
			messageId: msgId,
			fromId: user.id,
			threadId: inThreadId,
		},
	});
	if (encrypted === null) {
		// Encryption did not run (e.g. missing keys): drop the staged blobs
		// so they do not linger as orphans in IDB.
		await dropPreparedBlobs(prepared);
		return false;
	}

	const payload = JSON.stringify({
		v: encrypted.version,
		nonce: encrypted.nonce,
		senderKey: encrypted.senderKey,
		identityKey: encrypted.identityKey,
		identitySig: encrypted.identitySig,
		identityChain: encrypted.identityChain,
		envelopes: encrypted.envelopes,
	});

	const stored: Message = {
		id: msgId,
		chatId,
		fromId: user.id,
		fromNick: user.nick,
		text: encrypted.ciphertext,
		encrypted: true,
		encryptedPayload: payload,
		createdAt: now,
		editedAt: undefined,
		replyTo: undefined,
		files: fileInfos.length > 0 ? fileInfos : undefined,
		location: undefined, // location is now inside encrypted content
	};

	if (inThreadId === undefined) {
		await messagesRepo.upsert(stored, "queued");
	} else {
		await threadMessagesRepo.upsert(stored, inThreadId, "queued");
		await threadsRepo.bumpMessageCount(inThreadId, 1);
	}

	await outbox.enqueue({
		kind: "send",
		opId: genId(),
		chatId,
		msgId,
		text: encrypted.ciphertext,
		encrypted: true,
		encryptedPayload: payload,
		replyToId,
		pendingFileClientIds: uploadClientIds,
		fileHashes,
		createdAt: now,
		attempts: 0,
		threadId: inThreadId,
	});

	scheduleSync();
	return true;
}

// resolveEditTarget finds the row an edit refers to. The caller passes the
// thread that contains the message (undefined for the main feed): a parent
// message that started a thread lives in messagesRepo, a reply inside a thread
// lives in the thread store, and the edit must be written back to the store it
// came from.
async function resolveEditTarget(
	chatId: string,
	messageId: string,
	threadId: string | undefined,
): Promise<{
	current: StoredMessage | StoredThreadMessage;
	storageThreadId: string | undefined;
} | null> {
	if (threadId !== undefined) {
		const inThread = await threadMessagesRepo.getById(threadId, messageId);
		if (inThread !== undefined)
			return { current: inThread, storageThreadId: threadId };
	}
	const inChat = await messagesRepo.getById(chatId, messageId);
	if (inChat !== undefined)
		return { current: inChat, storageThreadId: undefined };

	const inAnyThread = await threadMessagesRepo.getByIdAny(messageId);
	if (inAnyThread !== undefined && inAnyThread.chatId === chatId) {
		return { current: inAnyThread, storageThreadId: inAnyThread.threadId };
	}
	return null;
}

async function doEditMessage(
	params: EditMessageParams,
	deps: SenderDeps,
): Promise<boolean> {
	const {
		chatId,
		messageId,
		text,
		pendingFiles,
		location,
		clearLocation,
		filesToRemove,
		threadId,
	} = params;
	const { token, user } = deps;
	const chat = await chatsRepo.getById(chatId);

	const target = await resolveEditTarget(chatId, messageId, threadId);
	if (target === null) return false;
	const { current, storageThreadId } = target;

	const filesForEdit =
		chat?.isBotChat === true && chat.botEncryptionMode === "server"
			? (pendingFiles ?? []).map((file) => ({ ...file, encrypted: false }))
			: (pendingFiles ?? []);
	const blobIds = await deps.prepareFiles(filesForEdit, token);
	const newFileInfos: FileInfo[] = filesForEdit.map((file, index) => ({
		...buildStoredFile(file),
		hash: blobIds[index]?.plaintextHash,
	}));
	const {
		fileKeys: newKeys,
		fileMeta: newMeta,
		fileHashes,
		uploadClientIds,
	} = buildFileMaps(blobIds);

	// Kept files must stay decryptable after the edit: recover the previous
	// content's fileKeys/fileMeta (keyed by plaintext hash) and merge them
	// under the new files' entries. Unknown removed hashes simply leave
	// harmless extra keys behind; missing keys would break recipients.
	const kept =
		user === null
			? { fileKeys: {}, fileMeta: {} }
			: await recoverKeptFileKeys(current, user.id, await getMyKeyPair());
	const fileKeys = { ...kept.fileKeys, ...newKeys };
	const fileMeta = { ...kept.fileMeta, ...newMeta };

	const removeSet = new Set(filesToRemove ?? []);
	const keptFileIds: string[] = (current.files ?? [])
		.filter((f) => !removeSet.has(f.id))
		.map((f) => f.id);
	const keptFiles: FileInfo[] = (current.files ?? []).filter(
		(f) => !removeSet.has(f.id),
	);
	const mergedFiles: FileInfo[] | undefined =
		newFileInfos.length > 0
			? [...keptFiles, ...newFileInfos]
			: keptFiles.length > 0
				? keptFiles
				: undefined;

	const now = new Date().toISOString();
	const nextLocation: Location | undefined =
		clearLocation === true ? undefined : (location ?? current.location);

	if (
		chat?.isBotChat === true &&
		chat.botEncryptionMode !== "server" &&
		chat.botEncryptionMode !== "e2ee"
	) {
		await dropPreparedBlobs(blobIds);
		return false;
	}
	const nextStatus = statusForEdit(
		current.status === "deleted" ? "sent" : current.status,
	);
	const { status: _ignored, _updatedAt: _u, ...base } = current;
	void _ignored;
	void _u;

	if (chat?.isBotChat === true && chat.botEncryptionMode === "server") {
		const updated: Message = {
			...base,
			text,
			encrypted: false,
			encryptedPayload: undefined,
			files: mergedFiles,
			location: nextLocation,
			editedAt: now,
		};
		if (storageThreadId === undefined) {
			await messagesRepo.upsert(updated, nextStatus);
		} else {
			await threadMessagesRepo.upsert(updated, storageThreadId, nextStatus);
		}
		await outbox.enqueue({
			kind: "edit",
			opId: genId(),
			chatId,
			messageId,
			text,
			encrypted: false,
			pendingFileClientIds: uploadClientIds,
			fileHashes,
			keptFileIds,
			filesToRemove: filesToRemove ?? [],
			clearLocation: clearLocation === true,
			clientEditedAt: now,
			createdAt: now,
			attempts: 0,
			threadId: storageThreadId,
		});
		scheduleSync();
		return true;
	}

	const encrypted = await encryptContentOrCleanup({
		deps,
		prepared: blobIds,
		token,
		chatId,
		content: { text, location: nextLocation },
		fileKeys,
		fileMeta,
		binding: {
			messageId,
			fromId: current.fromId,
			threadId: storageThreadId,
		},
	});
	if (encrypted === null) {
		await dropPreparedBlobs(blobIds);
		return false;
	}

	const payload = JSON.stringify({
		v: encrypted.version,
		nonce: encrypted.nonce,
		senderKey: encrypted.senderKey,
		identityKey: encrypted.identityKey,
		identitySig: encrypted.identitySig,
		identityChain: encrypted.identityChain,
		envelopes: encrypted.envelopes,
	});

	const updated: Message = {
		...base,
		text: encrypted.ciphertext,
		encrypted: true,
		encryptedPayload: payload,
		files: mergedFiles,
		location: undefined, // location is now inside encrypted content
		editedAt: now,
	};

	if (storageThreadId === undefined) {
		await messagesRepo.upsert(updated, nextStatus);
	} else {
		await threadMessagesRepo.upsert(updated, storageThreadId, nextStatus);
	}

	await outbox.enqueue({
		kind: "edit",
		opId: genId(),
		chatId,
		messageId,
		text: encrypted.ciphertext,
		encrypted: true,
		encryptedPayload: payload,
		pendingFileClientIds: uploadClientIds,
		fileHashes,
		keptFileIds,
		filesToRemove: filesToRemove ?? [],
		clearLocation: clearLocation === true,
		clientEditedAt: now,
		createdAt: now,
		attempts: 0,
		threadId: storageThreadId,
	});

	scheduleSync();
	return true;
}

async function doDeleteMessage(
	chatId: string,
	messageId: string,
	threadId?: string,
) {
	const current = threadId
		? await threadMessagesRepo.getById(threadId, messageId)
		: await messagesRepo.getById(chatId, messageId);

	// A failed *edit* does not mean the message never reached the server: the
	// row was delivered earlier and must be deleted server-side. Only a failed
	// or queued send is still local and can be cancelled outright.
	const { sendOp, editOp } = await outbox.findSendOrEdit(chatId, messageId);
	const failedEditOnly =
		current?.status === "failed" &&
		sendOp === undefined &&
		editOp !== undefined;

	// A queued send has not left the device yet: deleting it must cancel the
	// operation (and its staged blobs), not enqueue a delete that runs after
	// the message has already reached every recipient.
	if (
		(current?.status === "queued" || current?.status === "failed") &&
		!failedEditOnly
	) {
		await outbox.cancel(chatId, messageId);
		if (threadId === undefined) {
			await messagesRepo.remove(chatId, messageId);
		} else {
			await threadMessagesRepo.remove(threadId, messageId);
		}
	} else {
		if (failedEditOnly) {
			// The edit is dead (its target is being deleted); drop it together
			// with its staged blobs before queueing the real delete.
			await outbox.cancel(chatId, messageId);
		}
		if (current !== undefined) {
			if (threadId === undefined) {
				await messagesRepo.applyDelete(chatId, messageId);
			} else {
				await threadMessagesRepo.applyDelete(threadId, messageId);
			}
		}
		await outbox.enqueue({
			kind: "delete",
			opId: genId(),
			chatId,
			messageId,
			createdAt: new Date().toISOString(),
			attempts: 0,
			threadId,
		});
	}

	scheduleSync();
}

async function doRetryMessage(
	chatId: string,
	messageId: string,
	threadId?: string,
) {
	const current = threadId
		? await threadMessagesRepo.getById(threadId, messageId)
		: await messagesRepo.getById(chatId, messageId);
	if (current === undefined) return;

	await outbox.resetFailed(chatId, messageId);

	if (threadId === undefined) {
		await messagesRepo.markStatus(chatId, messageId, "queued");
	} else {
		await threadMessagesRepo.markStatus(threadId, messageId, "queued");
	}
	scheduleSync();
}

async function doCancelSendMessage(
	chatId: string,
	messageId: string,
	threadId?: string,
) {
	const current = threadId
		? await threadMessagesRepo.getById(threadId, messageId)
		: await messagesRepo.getById(chatId, messageId);
	if (current === undefined) return;
	if (current.status !== "queued" && current.status !== "failed") return;

	await outbox.cancel(chatId, messageId);

	if (threadId === undefined) {
		await messagesRepo.remove(chatId, messageId);
	} else {
		await threadMessagesRepo.remove(threadId, messageId);
	}
}

export function useMessageSender({
	token,
}: UseMessageSenderParams): UseMessageSenderReturn {
	const { activeAccount } = useAuth();
	const user = activeAccount?.user ?? null;

	const sendMessage = useCallback(
		(params: SendMessageParams) =>
			doSendMessage(params, {
				user,
				prepareFiles,
				encryptForChat,
				token,
			}),
		[user, token],
	);

	const editMessage = useCallback(
		(params: EditMessageParams) =>
			doEditMessage(params, {
				user,
				prepareFiles,
				encryptForChat,
				token,
			}),
		[user, token],
	);

	const deleteMessage = useCallback(
		(chatId: string, messageId: string, threadId?: string) =>
			doDeleteMessage(chatId, messageId, threadId),
		[],
	);

	const retryMessage = useCallback(
		(chatId: string, messageId: string, threadId?: string) =>
			doRetryMessage(chatId, messageId, threadId),
		[],
	);

	const cancelSendMessage = useCallback(
		(chatId: string, messageId: string, threadId?: string) =>
			doCancelSendMessage(chatId, messageId, threadId),
		[],
	);

	return {
		sendMessage,
		editMessage,
		deleteMessage,
		retryMessage,
		cancelSendMessage,
	};
}

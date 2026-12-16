/* eslint-disable max-lines -- the plaintext bot and encrypted paths share the same send/edit pipeline. */

import { useCallback } from "react";
import { chatsRepo } from "../db/chatsRepo.ts";
import { getActiveAccountKey } from "../db/init.ts";
import { messagesRepo } from "../db/messagesRepo.ts";
import {
	writeOptimisticDelete,
	writeOptimisticMessage,
} from "../db/optimisticWrites.ts";
import type {
	PendingBlob,
	StoredMessage,
	StoredThreadMessage,
} from "../db/schema.ts";
import { threadMessagesRepo } from "../db/threadMessagesRepo.ts";
import {
	buildFileMaps,
	type EncryptResult,
	encryptedPayloadJSON,
	encryptForChat,
	type PreparedFile,
	prepareFilePayloads,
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
import { webCrypto } from "../platform/crypto.ts";
import { outbox } from "../sync/outbox/outbox.ts";
import { scheduleSync } from "../sync/syncEngine.ts";
import type {
	Chat,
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
	return webCrypto.randomUUID();
}

function statusForEdit(current: MessageStatus): MessageStatus {
	return current === "failed" ? "queued" : current;
}

// Plaintext chats skip the E2EE pipeline: a server-mode bot has no key path,
// and a public channel is plaintext by design so late subscribers can read
// the whole history.
function isPlaintextChat(chat: Chat | undefined): boolean {
	if (chat === undefined) return false;
	if (chat.isBotChat === true && chat.botEncryptionMode === "server") {
		return true;
	}

	return chat.type === "channel" && chat.encryptionMode === "server";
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
	prepareFilePayloads: (
		pending: PendingFile[],
		token: string | undefined,
	) => Promise<{ prepared: PreparedFile[]; blobs: PendingBlob[] }>;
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
	if (isPlaintextChat(chat)) {
		// Plaintext chats: files stay plaintext too, because neither the bot
		// protocol nor a public channel has an encrypted file transport.
		const forcedFiles = (pendingFiles ?? []).map((file) => ({
			...file,
			encrypted: false,
		}));
		const { prepared, blobs } = await deps.prepareFilePayloads(
			forcedFiles,
			token,
		);
		const fileInfos: FileInfo[] = forcedFiles.map((file, index) => ({
			...buildStoredFile(file),
			hash: prepared[index]?.plaintextHash,
		}));
		const { fileHashes, uploadClientIds } = buildFileMaps(prepared);
		const plainMsgId = genId();
		const plainNow = new Date().toISOString();
		const stored: Message = {
			id: plainMsgId,
			chatId,
			fromId: user.id,
			fromNick: user.nick,
			text,
			encrypted: false,
			createdAt: plainNow,
			files: fileInfos.length > 0 ? fileInfos : undefined,
			location,
		};
		// One commit for the row, the staged blobs and the op: a crash in
		// between can no longer strand blobs without a message or a queued
		// row without an operation. Errors propagate to the caller's toast.
		await writeOptimisticMessage({
			message: stored,
			storageThreadId: inThreadId,
			status: "queued",
			blobs,
			op: {
				kind: "send",
				opId: genId(),
				chatId,
				msgId: plainMsgId,
				text,
				encrypted: false,
				replyToId,
				pendingFileClientIds: uploadClientIds,
				fileHashes,
				location,
				createdAt: plainNow,
				attempts: 0,
				threadId: inThreadId,
			},
			bumpThreadCount: inThreadId !== undefined,
		});
		scheduleSync();
		return true;
	}

	const msgId = genId();
	const now = new Date().toISOString();

	// Prepare files: skip upload for files already on server (by hash).
	// Keys are indexed by plaintext hash (not file ID) because the server
	// assigns different IDs to the same content on each side. The blobs stay
	// in memory: the atomic writer persists them together with the row and op.
	const { prepared, blobs } = await deps.prepareFilePayloads(
		pendingFiles ?? [],
		token,
	);
	const fileInfos: FileInfo[] = (pendingFiles ?? []).map((file, index) => ({
		...buildStoredFile(file),
		hash: prepared[index]?.plaintextHash,
	}));
	const { fileKeys, fileMeta, fileHashes, uploadClientIds } =
		buildFileMaps(prepared);

	// Encryption throws on failure and returns null when it did not run
	// (e.g. missing keys): nothing was staged yet, so both cases simply
	// propagate or bail out without leaving orphans.
	const encrypted = await deps.encryptForChat(
		token,
		chatId,
		{ text, location },
		fileKeys,
		fileMeta,
		{
			messageId: msgId,
			fromId: user.id,
			threadId: inThreadId,
		},
	);
	if (encrypted === null) {
		return false;
	}

	const payload = encryptedPayloadJSON(encrypted);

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

	await writeOptimisticMessage({
		message: stored,
		storageThreadId: inThreadId,
		status: "queued",
		blobs,
		op: {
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
		},
		bumpThreadCount: inThreadId !== undefined,
	});

	// Seed only after the row committed: a failed encrypt or a rolled-back
	// write must not leave plaintext in the decrypt cache for a message
	// that was never sent.
	await seedDecryptedPreviews(pendingFiles ?? [], prepared, fileKeys);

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

	const filesForEdit = isPlaintextChat(chat)
		? (pendingFiles ?? []).map((file) => ({ ...file, encrypted: false }))
		: (pendingFiles ?? []);
	const blobPayloads = await deps.prepareFilePayloads(filesForEdit, token);
	const prepared = blobPayloads.prepared;
	const stagedBlobs = blobPayloads.blobs;
	const newFileInfos: FileInfo[] = filesForEdit.map((file, index) => ({
		...buildStoredFile(file),
		hash: prepared[index]?.plaintextHash,
	}));
	const {
		fileKeys: newKeys,
		fileMeta: newMeta,
		fileHashes,
		uploadClientIds,
	} = buildFileMaps(prepared);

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
		// Nothing was staged yet (payloads live in memory), so just bail out.
		return false;
	}
	const nextStatus = statusForEdit(
		current.status === "deleted" ? "sent" : current.status,
	);
	const { status: _ignored, _updatedAt: _u, ...base } = current;
	void _ignored;
	void _u;

	if (isPlaintextChat(chat)) {
		const updated: Message = {
			...base,
			text,
			encrypted: false,
			encryptedPayload: undefined,
			files: mergedFiles,
			location: nextLocation,
			editedAt: now,
		};
		await writeOptimisticMessage({
			message: updated,
			storageThreadId,
			status: nextStatus,
			blobs: stagedBlobs,
			op: {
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
			},
		});
		scheduleSync();
		return true;
	}

	const encrypted = await deps.encryptForChat(
		token,
		chatId,
		{ text, location: nextLocation },
		fileKeys,
		fileMeta,
		{
			messageId,
			fromId: current.fromId,
			threadId: storageThreadId,
		},
	);
	if (encrypted === null) {
		// Encryption did not run: the payload blobs were never persisted.
		return false;
	}

	const payload = encryptedPayloadJSON(encrypted);

	const updated: Message = {
		...base,
		text: encrypted.ciphertext,
		encrypted: true,
		encryptedPayload: payload,
		files: mergedFiles,
		location: undefined, // location is now inside encrypted content
		editedAt: now,
	};

	await writeOptimisticMessage({
		message: updated,
		storageThreadId,
		status: nextStatus,
		blobs: stagedBlobs,
		op: {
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
		},
	});

	scheduleSync();
	return true;
}

// cancelQueuedOps gathers every queued send/edit op for a message plus the
// union of their staged blobs: deleting or cancelling must drop both, or the
// survivor replays against a row that no longer exists (doomed 404 at best).
function cancelQueuedOps(
	sendOp: { opId: string; pendingFileClientIds?: string[] } | undefined,
	editOp: { opId: string; pendingFileClientIds?: string[] } | undefined,
): { cancelOpIds: string[]; cancelBlobIds: string[] } {
	const ops = [sendOp, editOp].filter((o) => o !== undefined);
	const blobIds = new Set<string>();
	for (const op of ops) {
		for (const id of op.pendingFileClientIds ?? []) blobIds.add(id);
	}
	return { cancelOpIds: ops.map((o) => o.opId), cancelBlobIds: [...blobIds] };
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
	// the message has already reached every recipient. Row removal, op
	// cancellation and blob cleanup commit together; errors propagate.
	if (
		(current?.status === "queued" || current?.status === "failed") &&
		!failedEditOnly
	) {
		await writeOptimisticDelete({
			chatId,
			messageId,
			storageThreadId: threadId,
			mode: "remove",
			...cancelQueuedOps(sendOp, editOp),
		});
	} else {
		await writeOptimisticDelete({
			chatId,
			messageId,
			storageThreadId: threadId,
			mode: "tombstone",
			op: {
				kind: "delete",
				opId: genId(),
				chatId,
				messageId,
				createdAt: new Date().toISOString(),
				attempts: 0,
				threadId,
			},
			// A queued edit is dead (its target is being deleted); drop it with
			// its staged blobs in the same commit as the tombstone.
			...cancelQueuedOps(undefined, editOp),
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

	// Same shape as the delete cancel-branch: the row, its queued ops and
	// the staged blobs disappear in one commit instead of three separate steps.
	const { sendOp, editOp } = await outbox.findSendOrEdit(chatId, messageId);
	await writeOptimisticDelete({
		chatId,
		messageId,
		storageThreadId: threadId,
		mode: "remove",
		...cancelQueuedOps(sendOp, editOp),
	});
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
				prepareFilePayloads,
				encryptForChat,
				token,
			}),
		[user, token],
	);

	const editMessage = useCallback(
		(params: EditMessageParams) =>
			doEditMessage(params, {
				user,
				prepareFilePayloads,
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

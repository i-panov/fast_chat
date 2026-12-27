/* eslint-disable max-lines -- plaintext and encrypted send/edit/delete share one pipeline. */
import {
	buildFileMaps,
	encryptedPayloadJSON,
	type encryptForChat,
	type PreparedFile,
	type prepareFilePayloads,
} from "../e2ee/chat-encrypt.ts";
import type { FileKey } from "../e2ee/file-crypto.ts";
import { getMyKeyPair } from "../e2ee/keys.ts";
import { recoverKeptFileKeys } from "../e2ee/message.ts";

export { encryptForChat, prepareFilePayloads } from "../e2ee/chat-encrypt.ts";

import {
	chatsRepo,
	messagesRepo,
	threadMessagesRepo,
} from "../repositories.ts";
import { getCrypto, getFileCache, getNotifications } from "../runtime.ts";
import {
	writeOptimisticDelete,
	writeOptimisticMessage,
} from "../storage/optimisticWrites.ts";
import { getActiveAccountKey } from "../storage.ts";
import { outbox } from "../sync/outbox/outbox.ts";
import { scheduleSync } from "../sync/syncEngine.ts";
import type {
	Chat,
	FileInfo,
	Location,
	Message,
	MessageStatus,
} from "../types/api.ts";
import type { StoredMessage, StoredThreadMessage } from "../types/storage.ts";
import { parseMentions } from "../utils/mentions.ts";

export interface PendingFileForSend {
	id: string;
	file: Blob;
	blobUrl: string;
	originalName: string;
	size: number;
	mimeType: string;
	fileType: "photo" | "video" | "audio" | "file";
	encrypted?: boolean;
}

export interface SendMessageParams {
	chatId: string;
	text: string;
	pendingFiles?: PendingFileForSend[];
	location?: Location;
	replyToId?: string;
	threadId?: string;
}

export interface EditMessageParams {
	chatId: string;
	messageId: string;
	text: string;
	pendingFiles?: PendingFileForSend[];
	location?: Location | null;
	clearLocation?: boolean;
	filesToRemove?: string[];
	threadId?: string;
}

export interface SenderDeps {
	user: { id: string; nick: string } | null;
	prepareFilePayloads: typeof prepareFilePayloads;
	encryptForChat: typeof encryptForChat;
	token: string | undefined;
	maxFileBytes?: number;
}

// Reject oversized attachments before hashing/encrypting/reading them. The
// server enforces the same limit, but failing here avoids wasting time on a
// multi-gigabyte file that will be refused.
function rejectOversizedFiles(
	files: PendingFileForSend[] | undefined,
	maxFileBytes: number | undefined,
): boolean {
	if (maxFileBytes === undefined) return false;
	const tooLarge = (files ?? []).find((file) => file.size > maxFileBytes);
	if (tooLarge === undefined) return false;
	getNotifications().notify("error.fileTooLarge", {
		name: tooLarge.originalName,
	});
	return true;
}

export function genId(): string {
	return getCrypto().randomUUID();
}

export function statusForEdit(current: MessageStatus): MessageStatus {
	return current === "failed" ? "queued" : current;
}

// Plaintext chats skip the E2EE pipeline: a server-mode bot has no key path,
// and a public channel is plaintext by design so late subscribers can read
// the whole history.
export function isPlaintextChat(chat: Chat | undefined): boolean {
	if (chat === undefined) return false;
	if (chat.isBotChat === true && chat.botEncryptionMode === "server") {
		return true;
	}

	return chat.type === "channel" && chat.encryptionMode === "server";
}

export function buildStoredFile(pf: PendingFileForSend): FileInfo {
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
export async function seedDecryptedPreviews(
	pending: PendingFileForSend[],
	prepared: PreparedFile[],
	fileKeys: Record<string, FileKey>,
): Promise<void> {
	const accountKey = getActiveAccountKey();
	for (const [index, file] of pending.entries()) {
		const hash = prepared[index]?.plaintextHash;
		if (hash === undefined || file.size > SEED_PREVIEW_MAX_BYTES) continue;
		const fileKey = fileKeys[hash];
		if (fileKey === undefined) continue;
		const cacheKey = getFileCache().decryptedHashCacheKey(hash, fileKey);
		// The URL first: the bubble that renders the server copy then shows
		// the same bytes in the same frame, with no spinner in between.
		getFileCache().rememberDecryptedUrl(cacheKey, file.file);
		try {
			await getFileCache().cacheDecryptedFile(cacheKey, file.file, accountKey);
		} catch {
			// A full or blocked IndexedDB keeps the old behaviour: the
			// attachment is downloaded once the row arrives.
		}
	}
}

export async function doSendMessage(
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
	if (rejectOversizedFiles(pendingFiles, deps.maxFileBytes)) return false;
	const chat = await chatsRepo.getById(chatId);
	const mentions = parseMentions(text, chat?.members ?? [], user.id).mentionIds;
	const mentionField = mentions.length > 0 ? mentions : undefined;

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
			mentions: mentionField,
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
				mentions: mentionField,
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
		mentions: mentionField,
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
			mentions: mentionField,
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
export async function resolveEditTarget(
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

	const inAnyThread = await threadMessagesRepo.getByIdAny(messageId, chatId);
	if (inAnyThread !== undefined && inAnyThread.chatId === chatId) {
		return { current: inAnyThread, storageThreadId: inAnyThread.threadId };
	}
	return null;
}

export async function doEditMessage(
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
	if (rejectOversizedFiles(pendingFiles, deps.maxFileBytes)) return false;
	const chat = await chatsRepo.getById(chatId);

	const target = await resolveEditTarget(chatId, messageId, threadId);
	if (target === null) return false;
	const { current, storageThreadId } = target;
	const mentionIds = parseMentions(
		text,
		chat?.members ?? [],
		user?.id ?? current.fromId,
	).mentionIds;
	const mentionField = mentionIds.length > 0 ? mentionIds : [];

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
			mentions: mentionField,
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
				mentions: mentionField,
				clientEditedAt: now,
				baseEditedAt: current.editedAt,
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
		mentions: mentionField,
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
			mentions: mentionField,
			clientEditedAt: now,
			baseEditedAt: current.editedAt,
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
export function cancelQueuedOps(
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

export async function doDeleteMessage(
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

export async function doRetryMessage(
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

export async function doCancelSendMessage(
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

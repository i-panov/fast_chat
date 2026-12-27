import { decryptFileBlob } from "../e2ee/file-crypto.ts";
import { getCrypto, getFiles, getNotifications } from "../runtime.ts";
import type { Message } from "../types/api.ts";
import { authHeadersForUrl } from "../utils/url.ts";
import type { PendingFileForSend, SendMessageParams } from "./messageSender.ts";

class ForwardFileTooLargeError extends Error {
	constructor(name: string) {
		super(`forward file is too large: ${name}`);
		this.name = "ForwardFileTooLargeError";
	}
}

function assertWithinLimit(
	name: string,
	size: number,
	maxFileBytes: number | undefined,
): void {
	if (maxFileBytes === undefined || size <= maxFileBytes) return;
	getNotifications().notify("error.fileTooLarge", { name });
	throw new ForwardFileTooLargeError(name);
}

// Reject oversized attachments from message metadata before downloading or
// decrypting anything: forwarding a multi-gigabyte file that the server will
// refuse wastes bandwidth and memory. The plaintext size is checked again
// after fetching/decrypting in case metadata is stale or server-provided.
export function assertForwardable(
	message: Message,
	maxFileBytes: number | undefined,
): void {
	for (const file of message.files ?? []) {
		assertWithinLimit(file.originalName, file.size, maxFileBytes);
	}
}

export async function forwardAttachments(
	message: Message,
	token: string | undefined,
	maxFileBytes?: number,
): Promise<PendingFileForSend[]> {
	assertForwardable(message, maxFileBytes);
	const out: PendingFileForSend[] = [];
	try {
		for (const file of message.files ?? []) {
			const key =
				(file.hash === undefined ? undefined : message.fileKeys?.[file.hash]) ??
				message.fileKeys?.[file.id];
			// Never leak the bearer token to a cross-origin URL supplied by the
			// server: only the configured origin may receive Authorization.
			const headers = authHeadersForUrl(file.url, token);
			const response = await fetch(file.url, { headers });
			if (!response.ok) throw new Error(`forward fetch ${response.status}`);
			const blob = await response.blob();
			let plain = blob;
			if (key !== undefined) {
				plain = await decryptFileBlob(blob, key, file.mimeType);
			}
			assertWithinLimit(file.originalName, plain.size, maxFileBytes);
			const local = getFiles().createFile(
				plain,
				file.originalName,
				file.mimeType,
			);
			out.push({
				id: getCrypto().randomUUID(),
				file: local,
				blobUrl: getFiles().createObjectUrl(plain),
				originalName: file.originalName,
				size: plain.size,
				mimeType: file.mimeType,
				fileType: file.fileType,
				encrypted: true,
			});
		}
		return out;
	} catch (error) {
		for (const file of out) {
			try {
				getFiles().revokeObjectUrl(file.blobUrl);
			} catch {
				// Cleanup must not mask the forwarding failure.
			}
		}
		throw error;
	}
}

export async function forwardMessage(params: {
	targetChatId: string;
	message: Message;
	token: string | undefined;
	maxFileBytes?: number;
	sendMessage: (opts: SendMessageParams) => Promise<boolean | undefined>;
}): Promise<boolean> {
	const { targetChatId, message, token, maxFileBytes, sendMessage } = params;
	if (message.undecryptable === true) return false;
	if (
		message.text.trim() === "" &&
		(message.files ?? []).length === 0 &&
		message.location === undefined
	) {
		return false;
	}
	try {
		assertForwardable(message, maxFileBytes);
	} catch {
		return false;
	}
	let pendingFiles: PendingFileForSend[] = [];
	let stored = false;
	try {
		pendingFiles = await forwardAttachments(message, token, maxFileBytes);
		stored =
			(await sendMessage({
				chatId: targetChatId,
				text: message.text,
				location: message.location,
				pendingFiles,
			})) === true;
		return stored;
	} catch {
		return false;
	} finally {
		if (!stored) {
			for (const file of pendingFiles) {
				getFiles().revokeObjectUrl(file.blobUrl);
			}
		}
	}
}

import { decryptFileStream } from "../e2ee/file-crypto.ts";
import { getCrypto, getFiles } from "../runtime.ts";
import type { Message } from "../types/api.ts";
import type { PendingFileForSend, SendMessageParams } from "./messageSender.ts";

export async function forwardAttachments(
	message: Message,
	token: string | undefined,
): Promise<PendingFileForSend[]> {
	const out: PendingFileForSend[] = [];
	for (const file of message.files ?? []) {
		const key =
			(file.hash === undefined ? undefined : message.fileKeys?.[file.hash]) ??
			message.fileKeys?.[file.id];
		const headers: Record<string, string> = {};
		if (token !== undefined) headers.Authorization = `Bearer ${token}`;
		const response = await fetch(file.url, { headers });
		if (!response.ok) throw new Error(`forward fetch ${response.status}`);
		const blob = await response.blob();
		let plain = blob;
		if (key !== undefined) {
			const plainBytes = await decryptFileStream(
				new Uint8Array(await blob.arrayBuffer()),
				key,
			);
			plain = new Blob([new Uint8Array(plainBytes).buffer], {
				type: file.mimeType,
			});
		}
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
}

export async function forwardMessage(params: {
	targetChatId: string;
	message: Message;
	token: string | undefined;
	sendMessage: (opts: SendMessageParams) => Promise<boolean | undefined>;
}): Promise<boolean> {
	const { targetChatId, message, token, sendMessage } = params;
	if (message.undecryptable === true) return false;
	if (
		message.text.trim() === "" &&
		(message.files ?? []).length === 0 &&
		message.location === undefined
	) {
		return false;
	}
	let pendingFiles: PendingFileForSend[] = [];
	let stored = false;
	try {
		pendingFiles = await forwardAttachments(message, token);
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

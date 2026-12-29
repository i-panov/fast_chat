import { apiUrl } from "@fastchat/shared/api/runtime";
import type { FileInfo, Message } from "@fastchat/shared/types/api";
import { Directory, File as ExpoFile, Paths } from "expo-file-system";
import { translate } from "../../../i18n/store.ts";
import {
	attachmentCacheKeyFor,
	attachmentFileFor,
	attachmentRoot,
	enforceAttachmentCacheRetention,
} from "../../../platform/attachmentStore.ts";
import { resolveMobileObjectUrl } from "../../../platform/files.ts";
import {
	completeDownloadNotification,
	hideDownloadNotification,
	showDownloadNotificationProgress,
} from "../../../platform/localFileIntents.ts";
import { decryptFileToFile } from "../../../platform/streamingFileCrypto.ts";

export interface MobileAttachmentParams {
	token: string;
	userId: string;
	message: Message;
	file: FileInfo;
}

export type AttachmentStatus =
	| "idle"
	| "downloading"
	| "decrypting"
	| "ready"
	| "error";

export interface AttachmentSnapshot {
	status: AttachmentStatus;
	uri: string | null;
	progress: number;
	indeterminate: boolean;
	error: string | null;
}

export const IDLE_ATTACHMENT: AttachmentSnapshot = {
	status: "idle",
	uri: null,
	progress: 0,
	indeterminate: false,
	error: null,
};

const snapshots = new Map<string, AttachmentSnapshot>();
const listeners = new Map<string, Set<() => void>>();
const inflight = new Map<string, Promise<string>>();

// Bounds concurrent attachment downloads/decryptions while scrolling so a
// chat with many photos does not start N native downloads and N 4 MiB
// chunk buffers at once.
const MAX_CONCURRENT_ATTACHMENTS = 2;
let activeDownloads = 0;
const downloadQueue: Array<() => void> = [];

function scheduleAttachment<T>(task: () => Promise<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		const run = () => {
			activeDownloads += 1;
			void task()
				.then(resolve, reject)
				.finally(() => {
					activeDownloads -= 1;
					const next = downloadQueue.shift();
					if (next !== undefined) next();
				});
		};
		if (activeDownloads < MAX_CONCURRENT_ATTACHMENTS) run();
		else downloadQueue.push(run);
	});
}

function safeFileName(name: string): string {
	const withoutControls = Array.from(name)
		.filter((char) => char.charCodeAt(0) >= 32)
		.join("");
	const cleaned = withoutControls.replace(/[\\/:*?"<>|]/g, "_").trim();
	if (cleaned === "" || cleaned === "." || cleaned === "..") return "file";
	return cleaned.slice(-160);
}

function fileKeyOf(message: Message, file: FileInfo) {
	return (
		(file.hash === undefined ? undefined : message.fileKeys?.[file.hash]) ??
		message.fileKeys?.[file.id]
	);
}

export function attachmentCacheKey(params: MobileAttachmentParams): string {
	return attachmentCacheKeyFor(
		params.userId,
		params.file,
		fileKeyOf(params.message, params.file) !== undefined,
	);
}

export function attachmentFile(params: MobileAttachmentParams): ExpoFile {
	return attachmentFileFor({
		userId: params.userId,
		file: params.file,
		keyPresent: fileKeyOf(params.message, params.file) !== undefined,
		name: safeFileName(params.file.originalName),
	});
}

function expectedSize(file: FileInfo): number | null {
	return file.size > 0 ? file.size : null;
}

function cacheFileIsUsable(target: ExpoFile, file: FileInfo): boolean {
	if (!target.exists) return false;
	const expected = expectedSize(file);
	if (expected === null) return true;
	return target.size === expected;
}

function emit(key: string): void {
	const current = listeners.get(key);
	if (current === undefined) return;
	for (const listener of current) listener();
}

function updateSnapshot(key: string, patch: Partial<AttachmentSnapshot>): void {
	const previous = snapshots.get(key) ?? IDLE_ATTACHMENT;
	snapshots.set(key, { ...previous, ...patch });
	emit(key);
}

export function getStoredSnapshot(key: string): AttachmentSnapshot {
	return snapshots.get(key) ?? IDLE_ATTACHMENT;
}

export function getAttachmentSnapshot(
	params: MobileAttachmentParams,
): AttachmentSnapshot {
	const key = attachmentCacheKey(params);
	const current = snapshots.get(key);
	if (current !== undefined && current.status !== "idle") return current;
	const target = attachmentFile(params);
	if (cacheFileIsUsable(target, params.file)) {
		const ready: AttachmentSnapshot = {
			status: "ready",
			uri: target.uri,
			progress: 1,
			indeterminate: false,
			error: null,
		};
		snapshots.set(key, ready);
		return ready;
	}
	const idle: AttachmentSnapshot = { ...IDLE_ATTACHMENT };
	snapshots.set(key, idle);
	return idle;
}

export function subscribeAttachmentSnapshot(
	key: string,
	listener: () => void,
): () => void {
	let current = listeners.get(key);
	if (current === undefined) {
		current = new Set();
		listeners.set(key, current);
	}
	current.add(listener);
	return () => {
		const set = listeners.get(key);
		if (set === undefined) return;
		set.delete(listener);
		if (set.size === 0) listeners.delete(key);
	};
}

function cleanupFile(file: ExpoFile): void {
	try {
		if (file.exists) file.delete();
	} catch {
		// Best-effort cleanup of a partial download/decryption.
	}
}

const MAX_DOWNLOAD_ATTEMPTS = 3;
const DOWNLOAD_RETRY_DELAY_MS = 200;
const DOWNLOAD_FAILED_KEY = "media.downloadFailed";

function isRetryableDownloadError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	if (
		/No space left|ENOSPC|Permission denied|EACCES|DestinationAlreadyExists/i.test(
			message,
		)
	) {
		return false;
	}
	const status = /(?:response has status:|HTTP)\s*(\d{3})/i.exec(message);
	if (status !== null) {
		const code = Number(status[1]);
		return code === 408 || code === 429 || code >= 500;
	}
	return true;
}

async function downloadToTemp(
	absolute: string,
	temp: ExpoFile,
	token: string,
	onRatio: (ratio: number, indeterminate: boolean) => void,
): Promise<void> {
	let lastError: unknown = new Error(translate(DOWNLOAD_FAILED_KEY));
	for (let attempt = 1; attempt <= MAX_DOWNLOAD_ATTEMPTS; attempt += 1) {
		cleanupFile(temp);
		onRatio(0, false);
		try {
			await ExpoFile.downloadFileAsync(absolute, temp, {
				headers: { Authorization: `Bearer ${token}` },
				idempotent: true,
				onProgress: (data) => {
					if (data.totalBytes > 0) {
						onRatio(data.bytesWritten / data.totalBytes, false);
					} else {
						onRatio(0, true);
					}
				},
			});
			return;
		} catch (err) {
			lastError = err;
			if (attempt >= MAX_DOWNLOAD_ATTEMPTS || !isRetryableDownloadError(err)) {
				break;
			}
			await new Promise((resolve) => {
				setTimeout(resolve, DOWNLOAD_RETRY_DELAY_MS * attempt);
			});
		}
	}
	console.warn("attachment download failed", lastError);
	throw new Error(translate(DOWNLOAD_FAILED_KEY));
}

function validateDownloaded(temp: ExpoFile, file: FileInfo): void {
	const expected = expectedSize(file);
	if (expected !== null && temp.size !== expected) {
		throw new Error(translate("media.downloadIncomplete"));
	}
}

async function moveToTarget(temp: ExpoFile, target: ExpoFile): Promise<void> {
	if (target.exists) {
		try {
			target.delete();
		} catch {
			// overwrite below handles a stale target
		}
	}
	await temp.move(target, { overwrite: true });
}

async function materializeNow(
	params: MobileAttachmentParams,
	key: string,
	notify: boolean,
): Promise<string> {
	const { token, message, file } = params;
	const target = attachmentFile(params);
	if (cacheFileIsUsable(target, file)) {
		updateSnapshot(key, {
			status: "ready",
			uri: target.uri,
			progress: 1,
			indeterminate: false,
			error: null,
		});
		return target.uri;
	}
	if (target.exists) cleanupFile(target);
	try {
		new Directory(attachmentRoot(), key).create({
			intermediates: true,
			idempotent: true,
		});
		enforceAttachmentCacheRetention();
	} catch {
		// The move below reports a clearer failure if the directory is missing.
	}

	let lastNotifyAt = 0;
	let lastPercent = -1;
	let lastIndeterminate = false;
	const notifyProgress = (progress: number, indeterminate: boolean) => {
		if (!notify) return;
		const now = Date.now();
		const percent = Math.round(progress * 100);
		if (percent === lastPercent && indeterminate === lastIndeterminate) {
			return;
		}
		if (now - lastNotifyAt < 200 && percent < 100) return;
		lastNotifyAt = now;
		lastPercent = percent;
		lastIndeterminate = indeterminate;
		showDownloadNotificationProgress(
			key,
			file.originalName,
			translate("media.downloading", { percent }),
			progress,
			indeterminate,
		);
	};
	const report = (
		progress: number,
		status: "downloading" | "decrypting",
		indeterminate: boolean,
	) => {
		const clamped = Math.min(1, Math.max(0, progress));
		updateSnapshot(key, {
			status,
			uri: null,
			progress: clamped,
			indeterminate,
			error: null,
		});
		notifyProgress(clamped, indeterminate);
	};

	const tempPlain = new ExpoFile(Paths.cache, `${key}.part`);
	const tempEncrypted = new ExpoFile(Paths.cache, `${key}.enc.part`);
	const tempDecrypted = new ExpoFile(Paths.cache, `${key}.dec.part`);
	try {
		updateSnapshot(key, {
			status: "downloading",
			uri: null,
			progress: 0,
			indeterminate: false,
			error: null,
		});
		notifyProgress(0, false);
		if (file.url.startsWith("blob:")) {
			report(0.5, "downloading", false);
			const local = resolveMobileObjectUrl(file.url);
			if (local === undefined) {
				throw new Error("local attachment is gone");
			}
			cleanupFile(tempPlain);
			tempPlain.create({ overwrite: true });
			await tempPlain.write(new Uint8Array(await local.arrayBuffer()));
			validateDownloaded(tempPlain, file);
			await moveToTarget(tempPlain, target);
		} else {
			const absolute = /^https?:\/\//.test(file.url)
				? file.url
				: apiUrl(file.url);
			const keyValue = fileKeyOf(message, file);
			if (keyValue === undefined) {
				await downloadToTemp(absolute, tempPlain, token, (ratio, indet) => {
					report(ratio, "downloading", indet);
				});
				validateDownloaded(tempPlain, file);
				await moveToTarget(tempPlain, target);
			} else {
				await downloadToTemp(absolute, tempEncrypted, token, (ratio, indet) => {
					report(ratio * 0.85, "downloading", indet);
				});
				report(0.85, "decrypting", false);
				cleanupFile(tempDecrypted);
				tempDecrypted.create({ overwrite: true });
				await decryptFileToFile(
					tempEncrypted.uri,
					tempDecrypted,
					keyValue,
					(ratio) => {
						report(0.85 + ratio * 0.15, "decrypting", false);
					},
				);
				// decryptFileToFile already rejects truncated chunks and trailing
				// data; file.size may describe ciphertext for older/federated
				// messages, so do not gate opening on it here.
				await moveToTarget(tempDecrypted, target);
			}
		}
		enforceAttachmentCacheRetention();
		updateSnapshot(key, {
			status: "ready",
			uri: target.uri,
			progress: 1,
			indeterminate: false,
			error: null,
		});
		if (notify) {
			completeDownloadNotification(
				key,
				file.originalName,
				translate("media.fileDownloaded"),
				target.uri,
				file.mimeType,
			);
		}
		return target.uri;
	} catch (err) {
		cleanupFile(tempPlain);
		cleanupFile(tempEncrypted);
		cleanupFile(tempDecrypted);
		cleanupFile(target);
		const errorMessage =
			err instanceof Error && err.message !== ""
				? err.message
				: translate(DOWNLOAD_FAILED_KEY);
		updateSnapshot(key, {
			status: "error",
			uri: null,
			progress: 0,
			indeterminate: false,
			error: errorMessage,
		});
		if (notify) hideDownloadNotification(key);
		throw err instanceof Error ? err : new Error(errorMessage);
	}
}

export function ensureAttachment(
	params: MobileAttachmentParams,
	options: { notify?: boolean } = {},
): Promise<string> {
	const key = attachmentCacheKey(params);
	const existing = inflight.get(key);
	if (existing !== undefined) return existing;
	const task = scheduleAttachment(() =>
		materializeNow(params, key, options.notify === true),
	).finally(() => {
		inflight.delete(key);
	});
	inflight.set(key, task);
	return task;
}

export function materializeAttachment(
	params: MobileAttachmentParams,
): Promise<string> {
	return ensureAttachment(params, { notify: false });
}

export function clearAttachmentCache(): void {
	snapshots.clear();
	listeners.clear();
}

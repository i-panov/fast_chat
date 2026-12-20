import { apiUrl } from "@fastchat/shared/api/runtime";
import type { FileInfo, Message } from "@fastchat/shared/types/api";
import { File as ExpoFile, Paths } from "expo-file-system";
import { useCallback, useEffect, useRef, useState } from "react";
import { resolveMobileObjectUrl } from "../../../platform/files.ts";
import { decryptFileToFile } from "../../../platform/streamingFileCrypto.ts";

const attachmentCache = new Map<string, Promise<string>>();

function safeSuffix(name: string): string {
	const match = /\.([A-Za-z0-9]{1,8})$/.exec(name);
	return match === null ? "" : `.${match[1]}`;
}

function cacheName(
	userId: string,
	file: FileInfo,
	keyPresent: boolean,
): string {
	const cacheKey = `${userId}:${file.id}:${file.url}:${keyPresent ? "enc" : "plain"}`;
	return `fastchat-${cacheKey.replace(/[^A-Za-z0-9_.-]/g, "_")}${safeSuffix(file.originalName)}`;
}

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

export async function materializeAttachment(params: {
	token: string;
	userId: string;
	message: Message;
	file: FileInfo;
}): Promise<string> {
	const { token, userId, message, file } = params;
	const key =
		(file.hash === undefined ? undefined : message.fileKeys?.[file.hash]) ??
		message.fileKeys?.[file.id];
	const target = new ExpoFile(
		Paths.cache,
		cacheName(userId, file, key !== undefined),
	);
	if (target.exists) return target.uri;

	if (file.url.startsWith("blob:")) {
		// Locally-created (still-uploading) file: the registered blob is the
		// plaintext original, so copy it without trying to decrypt it.
		const local = resolveMobileObjectUrl(file.url);
		if (local === undefined) throw new Error("local attachment is gone");
		if (!target.exists) target.create({ overwrite: true });
		await target.write(new Uint8Array(await local.arrayBuffer()));
		return target.uri;
	}

	const absolute = /^https?:\/\//.test(file.url) ? file.url : apiUrl(file.url);
	// Stream directly to disk through native OkHttp instead of
	// fetch().blob(): the latter buffered the whole response in the JS
	// heap and OOM'ed on large photos/videos while scrolling.
	if (key === undefined) {
		const downloaded = await ExpoFile.downloadFileAsync(absolute, target, {
			headers: { Authorization: `Bearer ${token}` },
			idempotent: true,
		});
		return downloaded.uri;
	}
	const encrypted = new ExpoFile(
		Paths.cache,
		`fastchat-enc-${cacheName(userId, file, true)}`,
	);
	await ExpoFile.downloadFileAsync(absolute, encrypted, {
		headers: { Authorization: `Bearer ${token}` },
		idempotent: true,
	});
	try {
		if (!target.exists) target.create({ overwrite: true });
		await decryptFileToFile(encrypted.uri, target, key);
		return target.uri;
	} finally {
		try {
			if (encrypted.exists) encrypted.delete();
		} catch {
			// Best-effort temp cleanup.
		}
	}
}

function materializeOnce(params: {
	token: string;
	userId: string;
	message: Message;
	file: FileInfo;
}): Promise<string> {
	const { userId, message, file } = params;
	const key =
		(file.hash === undefined ? undefined : message.fileKeys?.[file.hash]) ??
		message.fileKeys?.[file.id];
	const cacheKey = `${userId}:${file.id}:${file.url}:${key?.key ?? "plain"}`;
	let pending = attachmentCache.get(cacheKey);
	if (pending === undefined) {
		pending = scheduleAttachment(() => materializeAttachment(params));
		attachmentCache.set(cacheKey, pending);
		void pending.catch(() => attachmentCache.delete(cacheKey));
	}
	return pending;
}

export function useMobileAttachment(params: {
	token: string;
	userId: string;
	message: Message;
	file: FileInfo;
	/** Images load automatically; other files only on explicit action. */
	autoLoad?: boolean;
}): {
	uri: string | null;
	error: string | null;
	loading: boolean;
	load: () => Promise<string | null>;
} {
	const { token, userId, message, file, autoLoad = true } = params;
	const [uri, setUri] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const aliveRef = useRef(true);
	useEffect(() => {
		aliveRef.current = true;
		return () => {
			aliveRef.current = false;
		};
	}, []);

	const load = useCallback(async (): Promise<string | null> => {
		setLoading(true);
		setError(null);
		try {
			const next = await materializeOnce({ token, userId, message, file });
			if (aliveRef.current) setUri(next);
			return next;
		} catch (err) {
			if (aliveRef.current) {
				setError(err instanceof Error ? err.message : "download failed");
			}
			return null;
		} finally {
			if (aliveRef.current) setLoading(false);
		}
	}, [file, message, token, userId]);

	useEffect(() => {
		if (!autoLoad) return;
		void load();
	}, [autoLoad, load]);

	return { uri, error, loading, load };
}

export function clearAttachmentCache(): void {
	attachmentCache.clear();
}

const fileUriCache = new Map<string, Promise<string>>();

function fileUriCacheKey(url: string, token: string): string {
	return `${token}:${url}`;
}

async function downloadToCache(url: string, token: string): Promise<string> {
	const absolute = /^https?:\/\//.test(url) ? url : apiUrl(url);
	const safe = url.replace(/[^A-Za-z0-9_.-]/g, "_").slice(-80);
	const target = new ExpoFile(Paths.cache, `fastchat-file-${safe}`);
	const downloaded = await ExpoFile.downloadFileAsync(absolute, target, {
		headers: { Authorization: `Bearer ${token}` },
		idempotent: true,
	});
	return downloaded.uri;
}

export function useMobileFileUri(
	url: string | undefined,
	token: string | undefined,
): { uri: string | null; error: string | null; retry: () => void } {
	const [uri, setUri] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		if (url === undefined || url === "" || token === undefined) {
			setUri(null);
			setError(null);
			return;
		}
		let alive = true;
		const key = fileUriCacheKey(url, token);
		let pending = fileUriCache.get(key);
		if (pending === undefined || attempt > 0) {
			fileUriCache.delete(key);
			pending = downloadToCache(url, token);
			fileUriCache.set(key, pending);
			void pending.catch(() => fileUriCache.delete(key));
		}
		void pending
			.then((next) => {
				if (alive) {
					setUri(next);
					setError(null);
				}
			})
			.catch((err: unknown) => {
				if (alive) {
					setError(err instanceof Error ? err.message : "download failed");
				}
			});
		return () => {
			alive = false;
		};
	}, [token, url, attempt]);

	const retry = () => {
		if (url === undefined || url === "" || token === undefined) return;
		fileUriCache.delete(fileUriCacheKey(url, token));
		setAttempt((n) => n + 1);
	};

	return { uri, error, retry };
}

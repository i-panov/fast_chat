import { apiUrl } from "@fastchat/shared/api/runtime";
import { decryptFileBlob } from "@fastchat/shared/e2ee/file-crypto";
import type { FileInfo, Message } from "@fastchat/shared/types/api";
import { File as ExpoFile, Paths } from "expo-file-system";
import { useEffect, useState } from "react";
import { resolveMobileObjectUrl } from "../../platform/files.ts";

const attachmentCache = new Map<string, Promise<string>>();

function safeSuffix(name: string): string {
	const match = /\.([A-Za-z0-9]{1,8})$/.exec(name);
	return match === null ? "" : `.${match[1]}`;
}

async function materializeAttachment(params: {
	token: string;
	userId: string;
	message: Message;
	file: FileInfo;
}): Promise<string> {
	const { token, userId, message, file } = params;
	const key =
		(file.hash === undefined ? undefined : message.fileKeys?.[file.hash]) ??
		message.fileKeys?.[file.id];
	let blob: Blob;
	if (file.url.startsWith("blob:")) {
		const local = resolveMobileObjectUrl(file.url);
		if (local === undefined) throw new Error("local attachment is gone");
		blob = local;
	} else {
		const url = /^https?:\/\//.test(file.url) ? file.url : apiUrl(file.url);
		const response = await fetch(url, {
			headers: { Authorization: `Bearer ${token}` },
		});
		if (!response.ok) throw new Error(`download failed ${response.status}`);
		blob = await response.blob();
	}
	if (key !== undefined) {
		blob = await decryptFileBlob(blob, key, file.mimeType);
	}
	const cacheKey = `${userId}:${file.id}:${file.url}:${key?.key ?? "plain"}`;
	const target = new ExpoFile(
		Paths.cache,
		`fastchat-${cacheKey.replace(/[^A-Za-z0-9_.-]/g, "_")}${safeSuffix(file.originalName)}`,
	);
	// expo-file-system@58: a File only references a path; it must be
	// created (overwrite) before write() — writing to a non-existent
	// file is what produced "undefined is not a function"-style failures
	// via the old uncreated-file path.
	if (!target.exists) {
		target.create({ overwrite: true });
	}
	await target.write(new Uint8Array(await blob.arrayBuffer()));
	return target.uri;
}

export function useMobileAttachment(params: {
	token: string;
	userId: string;
	message: Message;
	file: FileInfo;
}): { uri: string | null; error: string | null } {
	const { token, userId, message, file } = params;
	const [uri, setUri] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let alive = true;
		const key = `${userId}:${file.id}:${file.url}:${
			(file.hash === undefined ? undefined : message.fileKeys?.[file.hash])
				?.key ??
			message.fileKeys?.[file.id]?.key ??
			"plain"
		}`;
		let pending = attachmentCache.get(key);
		if (pending === undefined) {
			pending = materializeAttachment({ token, userId, message, file });
			attachmentCache.set(key, pending);
			void pending.catch(() => attachmentCache.delete(key));
		}
		void pending
			.then((next) => {
				if (alive) setUri(next);
			})
			.catch((err: unknown) => {
				if (alive) {
					setError(err instanceof Error ? err.message : "download failed");
				}
			});
		return () => {
			alive = false;
		};
	}, [token, userId, message, file]);

	return { uri, error };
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
	// Native download streams straight to disk (no Blob round-trip) and
	// carries the bearer header; idempotent overwrites an existing copy.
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

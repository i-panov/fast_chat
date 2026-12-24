import { apiUrl } from "@fastchat/shared/api/runtime";
import type { FileInfo, Message } from "@fastchat/shared/types/api";
import { File as ExpoFile, Paths } from "expo-file-system";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	type AttachmentSnapshot,
	attachmentCacheKey,
	clearAttachmentCache,
	ensureAttachment,
	getAttachmentSnapshot,
	getStoredSnapshot,
	IDLE_ATTACHMENT,
	type MobileAttachmentParams,
	materializeAttachment,
	subscribeAttachmentSnapshot,
} from "./mobileAttachmentManager.ts";

export { clearAttachmentCache, ensureAttachment, materializeAttachment };

function useAttachmentSnapshotState(
	params: MobileAttachmentParams | null,
): AttachmentSnapshot {
	const key = params === null ? null : attachmentCacheKey(params);
	const latestParams = useRef(params);
	latestParams.current = params;
	const [snapshot, setSnapshot] = useState<AttachmentSnapshot>(() =>
		params === null ? IDLE_ATTACHMENT : getAttachmentSnapshot(params),
	);

	useEffect(() => {
		if (key === null) {
			setSnapshot(IDLE_ATTACHMENT);
			return;
		}
		const currentParams = latestParams.current;
		if (currentParams !== null) {
			setSnapshot(getAttachmentSnapshot(currentParams));
		}
		return subscribeAttachmentSnapshot(key, () => {
			setSnapshot(getStoredSnapshot(key));
		});
	}, [key]);

	return snapshot;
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
	status: AttachmentSnapshot["status"];
	progress: number;
	indeterminate: boolean;
	error: string | null;
	loading: boolean;
	load: (options?: { notify?: boolean }) => Promise<string | null>;
} {
	const { token, userId, message, file, autoLoad = true } = params;
	const attachmentParams: MobileAttachmentParams = {
		token,
		userId,
		message,
		file,
	};
	const latestRef = useRef(attachmentParams);
	latestRef.current = attachmentParams;
	const key = attachmentCacheKey(attachmentParams);
	const snapshot = useAttachmentSnapshotState(attachmentParams);

	const load = useCallback(
		async (options?: { notify?: boolean }): Promise<string | null> => {
			try {
				return await ensureAttachment(latestRef.current, {
					notify: options?.notify === true,
				});
			} catch {
				return null;
			}
		},
		[],
	);

	useEffect(() => {
		if (!autoLoad || key === "") return;
		void ensureAttachment(latestRef.current, { notify: false }).catch(
			() => undefined,
		);
	}, [autoLoad, key]);

	return {
		uri: snapshot.uri,
		status: snapshot.status,
		progress: snapshot.progress,
		indeterminate: snapshot.indeterminate,
		error: snapshot.error,
		loading:
			snapshot.status === "downloading" || snapshot.status === "decrypting",
		load,
	};
}

export function useAttachmentSnapshot(
	params: MobileAttachmentParams | null,
): AttachmentSnapshot | null {
	const snapshot = useAttachmentSnapshotState(params);
	return params === null ? null : snapshot;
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

import { getCrypto, getFiles } from "../runtime.ts";
import { LargeFileThreshold } from "../types/api.ts";
import type { PendingFile } from "../types/chat.ts";
import { getFileType } from "../utils/files.ts";

export const MAX_PENDING_FILES = 10;

export type LargeFileHandler = (
	file: File,
	resolve: (encrypt: boolean) => void,
) => Promise<void> | void;

export type FileTooLargeHandler = (file: File) => void;

export async function createPendingFileEntries(params: {
	files: File[];
	existingCount: number;
	onLargeFile?: LargeFileHandler;
	maxFileBytes?: number;
	onFileTooLarge?: FileTooLargeHandler;
	onFilesLimit?: (dropped: number) => void;
}): Promise<PendingFile[]> {
	const {
		files,
		existingCount,
		onLargeFile,
		maxFileBytes,
		onFileTooLarge,
		onFilesLimit,
	} = params;
	const entries: PendingFile[] = [];
	let dropped = 0;
	for (const file of files) {
		if (existingCount + entries.length >= MAX_PENDING_FILES) {
			dropped += 1;
			continue;
		}
		if (maxFileBytes !== undefined && file.size > maxFileBytes) {
			onFileTooLarge?.(file);
			continue;
		}
		const exceedsThreshold = file.size > LargeFileThreshold;
		let encrypt = true;
		if (exceedsThreshold && onLargeFile !== undefined) {
			encrypt = await new Promise<boolean>((resolve) => {
				void onLargeFile(file, resolve);
			});
		}
		entries.push({
			id: getCrypto().randomUUID(),
			file,
			blobUrl: getFiles().createObjectUrl(file),
			originalName: file.name,
			size: file.size,
			mimeType: file.type,
			fileType: getFileType(file.type),
			encrypted: encrypt,
		});
	}
	if (dropped > 0) onFilesLimit?.(dropped);
	return entries;
}

// PendingFileUrlTracker owns object-URL cleanup so the hook never leaks or
// double-revokes previews. Ownership transferred to a sent row is forgotten
// instead of revoked.
export class PendingFileUrlTracker {
	private urls = new Set<string>();

	track(url: string): void {
		this.urls.add(url);
	}

	forget(url: string): void {
		this.urls.delete(url);
	}

	revoke(url: string): void {
		if (!this.urls.has(url)) return;
		try {
			getFiles().revokeObjectUrl(url);
		} catch {
			/* ignore */
		}
		this.urls.delete(url);
	}

	sync(prev: PendingFile[], next: PendingFile[]): void {
		const nextUrls = new Set(next.map((f) => f.blobUrl));
		for (const f of prev) {
			if (!nextUrls.has(f.blobUrl)) this.revoke(f.blobUrl);
		}
		for (const f of next) {
			if (!this.urls.has(f.blobUrl)) this.urls.add(f.blobUrl);
		}
	}

	dispose(): void {
		for (const url of [...this.urls]) {
			try {
				getFiles().revokeObjectUrl(url);
			} catch {
				/* ignore */
			}
		}
		this.urls.clear();
	}
}

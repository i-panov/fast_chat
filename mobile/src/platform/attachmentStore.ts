import type { FileInfo } from "@fastchat/shared/types/api";
import { Directory, File as ExpoFile, Paths } from "expo-file-system";

// Plaintext attachment cache lives in one dedicated directory so FileProvider
// exposes nothing else from cache/files and lock/logout/delete can wipe it.
export const ATTACHMENT_CACHE_DIR = "fastchat-attachments";
const ATTACHMENT_NAME_PREFIX = "fastchat-att-";
const MAX_ATTACHMENT_ENTRIES = 80;
const MAX_ATTACHMENT_BYTES = 200 * 1024 * 1024;

function sanitizePart(value: string): string {
	const cleaned = value.replace(/[^A-Za-z0-9_.-]/g, "_");
	return cleaned === "" ? "x" : cleaned.slice(0, 96);
}

function hash32(value: string): string {
	let hash = 2166136261;
	for (let i = 0; i < value.length; i += 1) {
		hash ^= value.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return (hash >>> 0).toString(36);
}

export function attachmentRoot(): Directory {
	return new Directory(Paths.cache, ATTACHMENT_CACHE_DIR);
}

export function attachmentCacheKeyFor(
	userId: string,
	file: FileInfo,
	keyPresent: boolean,
): string {
	const idPart = sanitizePart(file.id);
	const suffix = hash32(
		`${userId}:${file.id}:${file.url}:${keyPresent ? "enc" : "plain"}`,
	);
	return `${ATTACHMENT_NAME_PREFIX}${idPart}-${suffix}`;
}

export function attachmentFileFor(params: {
	userId: string;
	file: FileInfo;
	keyPresent: boolean;
	name: string;
}): ExpoFile {
	const dir = new Directory(
		attachmentRoot(),
		attachmentCacheKeyFor(params.userId, params.file, params.keyPresent),
	);
	return new ExpoFile(dir, params.name);
}

function entryName(entry: Directory | ExpoFile): string {
	return entry.uri.substring(entry.uri.lastIndexOf("/") + 1);
}

function cacheEntries(): Array<Directory | ExpoFile> {
	const out: Array<Directory | ExpoFile> = [];
	try {
		const root = attachmentRoot();
		if (root.exists) out.push(...root.list());
	} catch {
		// Missing attachment root has no entries to clean.
	}
	try {
		const cache = new Directory(Paths.cache);
		if (cache.exists) {
			for (const entry of cache.list()) {
				if (entryName(entry).startsWith(ATTACHMENT_NAME_PREFIX))
					out.push(entry);
			}
		}
	} catch {
		// Ignore unreadable cache directories.
	}
	return out;
}

export function clearAttachmentDiskCache(): void {
	try {
		const root = attachmentRoot();
		if (root.exists) {
			for (const entry of root.list()) {
				try {
					entry.delete();
				} catch {
					// Best-effort cleanup of a plaintext attachment.
				}
			}
		}
	} catch {
		// Cache cleanup must not break lock/logout.
	}
	for (const entry of cacheEntries()) {
		try {
			entry.delete();
		} catch {
			// Best-effort cleanup of temp/target directories.
		}
	}
}

export async function dropAttachmentFiles(
	files: FileInfo[] | undefined,
): Promise<void> {
	if (files === undefined || files.length === 0) return;
	const prefixes = new Set(
		files.map((file) => `${ATTACHMENT_NAME_PREFIX}${sanitizePart(file.id)}-`),
	);
	for (const entry of cacheEntries()) {
		const name = entryName(entry);
		let matched = false;
		for (const prefix of prefixes) {
			if (name.startsWith(prefix)) {
				matched = true;
				break;
			}
		}
		if (!matched) continue;
		try {
			entry.delete();
		} catch {
			// Best-effort: the row is already gone, cleanup repeats on lock.
		}
	}
}

function sizeOf(entry: Directory | ExpoFile): number {
	if (entry instanceof ExpoFile) return entry.size ?? 0;
	let total = 0;
	try {
		for (const child of entry.list()) total += sizeOf(child);
	} catch {
		// Missing/unreadable entry contributes zero.
	}
	return total;
}

export function enforceAttachmentCacheRetention(): void {
	try {
		const root = attachmentRoot();
		if (!root.exists) return;
		const entries = root.list().map((entry) => ({
			entry,
			size: sizeOf(entry),
			mtime:
				(entry as unknown as { modificationTime?: number }).modificationTime ??
				0,
		}));
		let total = entries.reduce((sum, item) => sum + item.size, 0);
		let count = entries.length;
		if (count <= MAX_ATTACHMENT_ENTRIES && total <= MAX_ATTACHMENT_BYTES) {
			return;
		}
		entries.sort((a, b) => a.mtime - b.mtime);
		for (const item of entries) {
			if (count <= MAX_ATTACHMENT_ENTRIES && total <= MAX_ATTACHMENT_BYTES) {
				break;
			}
			try {
				item.entry.delete();
				count -= 1;
				total -= item.size;
			} catch {
				// Best-effort eviction only.
			}
		}
	} catch {
		// Cache maintenance must never break attachment opening.
	}
}

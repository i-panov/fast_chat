import type { FileCachePort, FilesPort } from "@fastchat/shared/ports/platform";
import { clearAttachmentDiskCache } from "./attachmentStore.ts";

const MAX_REMEMBERED = 8;
const MAX_ACCOUNT_FILES = 200;

export interface MobileFileCache extends FileCachePort {
	dropForFileUrl(fileUrl: string): void;
}

// Session-scoped decrypted cache: ciphertext lives in SQLite/HTTP, while
// plaintext attachments stay only in RAM until the account locks/logs out.
export function createMobileFileCache(files: FilesPort): MobileFileCache {
	const remembered = new Map<string, string>();
	const decrypted = new Map<string, Map<string, Blob>>();

	const accountMap = (accountKey: string | null): Map<string, Blob> => {
		const key = accountKey ?? "anon";
		let map = decrypted.get(key);
		if (map === undefined) {
			map = new Map();
			decrypted.set(key, map);
		}
		return map;
	};

	return {
		async clearDecryptedFileCache(accountKey) {
			const key = accountKey ?? "anon";
			decrypted.delete(key);
			clearAttachmentDiskCache();
			for (const [cacheKey, url] of [...remembered]) {
				if (cacheKey.startsWith(`decrypted:${key}:`)) {
					files.revokeObjectUrl(url);
					remembered.delete(cacheKey);
				}
			}
		},
		rememberDecryptedUrl(cacheKey, blob) {
			const existing = remembered.get(cacheKey);
			if (existing !== undefined) {
				remembered.delete(cacheKey);
				remembered.set(cacheKey, existing);
				return;
			}
			const url = files.createObjectUrl(blob);
			remembered.set(cacheKey, url);
			while (remembered.size > MAX_REMEMBERED) {
				const oldest = remembered.keys().next();
				if (oldest.done === true) break;
				const evicted = remembered.get(oldest.value);
				remembered.delete(oldest.value);
				if (evicted !== undefined) files.revokeObjectUrl(evicted);
			}
		},
		async cacheDecryptedFile(cacheKey, blob, accountKey) {
			const map = accountMap(accountKey);
			map.delete(cacheKey);
			map.set(cacheKey, blob);
			while (map.size > MAX_ACCOUNT_FILES) {
				const oldest = map.keys().next();
				if (oldest.done === true) break;
				map.delete(oldest.value);
			}
		},
		decryptedHashCacheKey(fileHash, fileKey) {
			return `decrypted:hash:${fileHash}:${fileKey.key}`;
		},
		dropForFileUrl(fileUrl) {
			const needle = `decrypted:${fileUrl}:`;
			for (const map of decrypted.values()) {
				for (const key of [...map.keys()]) {
					if (key.startsWith(needle)) map.delete(key);
				}
			}
		},
	};
}

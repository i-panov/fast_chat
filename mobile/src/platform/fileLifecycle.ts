import type {
	FileLifecyclePort,
	FilesPort,
} from "@fastchat/shared/ports/platform";
import type { FileInfo } from "@fastchat/shared/types/api";
import { dropAttachmentFiles } from "./attachmentStore.ts";
import type { MobileFileCache } from "./fileCache.ts";

function isLocalPreview(url: string | undefined): url is string {
	return url?.startsWith("blob:") === true;
}

export function createMobileFileLifecycle(
	files: FilesPort,
	fileCache: MobileFileCache,
): FileLifecyclePort {
	return {
		dropReplacedLocalFileUrls(previous, next) {
			if (previous === undefined || previous.length === 0) return;
			const nextUrls = new Set((next ?? []).map((file) => file.url));
			for (const file of previous) {
				if (isLocalPreview(file.url) && !nextUrls.has(file.url)) {
					files.revokeObjectUrl(file.url);
				}
			}
		},
		releaseLocalFileUrls(filesList: FileInfo[] | undefined) {
			for (const file of filesList ?? []) {
				if (isLocalPreview(file.url)) files.revokeObjectUrl(file.url);
			}
		},
		async dropDecryptedFiles(filesList: FileInfo[] | undefined) {
			for (const file of filesList ?? []) {
				fileCache.dropForFileUrl(file.url);
			}
			await dropAttachmentFiles(filesList);
		},
	};
}

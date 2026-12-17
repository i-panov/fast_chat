import type { PendingFileForSend } from "@fastchat/shared/chat/messageSender";
import { DEFAULT_MAX_FILE_BYTES } from "@fastchat/shared/config/serverConfig";
import { getFileType } from "@fastchat/shared/utils/files";
import { File as ExpoFile } from "expo-file-system";
import { useCallback, useEffect, useRef, useState } from "react";
import { translate } from "../../i18n/store.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";

const MAX_PENDING_FILES = 10;

export function useMobilePendingFiles(
	platform: MobilePlatform,
	onError?: (message: string) => void,
) {
	const [pendingFiles, setPendingFiles] = useState<PendingFileForSend[]>([]);
	const filesRef = useRef(pendingFiles);
	useEffect(() => {
		filesRef.current = pendingFiles;
	}, [pendingFiles]);

	const pickFiles = useCallback(async (): Promise<void> => {
		try {
			const result = await ExpoFile.pickFileAsync({
				multipleFiles: true,
				mimeTypes: "*/*",
			});
			if (result.canceled) return;
			const remaining = MAX_PENDING_FILES - filesRef.current.length;
			if (remaining <= 0) {
				onError?.(
					translate("You can attach up to {{count}} files", {
						count: MAX_PENDING_FILES,
					}),
				);
				return;
			}
			const added: PendingFileForSend[] = [];
			for (const expoFile of result.result.slice(0, remaining)) {
				const size = expoFile.size;
				if (size > DEFAULT_MAX_FILE_BYTES) {
					onError?.(
						translate("File is too large: {{name}}", { name: expoFile.name }),
					);
					continue;
				}
				const mimeType = expoFile.type || "application/octet-stream";
				const buffer = await expoFile.arrayBuffer();
				const blob = new Blob([buffer], { type: mimeType });
				const localFile = platform.files.createFile(
					blob,
					expoFile.name,
					mimeType,
				);
				added.push({
					id: platform.crypto.randomUUID(),
					file: localFile,
					blobUrl: platform.files.createObjectUrl(blob),
					originalName: expoFile.name,
					size: blob.size,
					mimeType,
					fileType: getFileType(mimeType),
					encrypted: true,
				});
			}
			if (added.length > 0) {
				setPendingFiles((current) => [...current, ...added]);
				filesRef.current = [...filesRef.current, ...added];
			}
		} catch (err) {
			onError?.(
				err instanceof Error ? err.message : translate("Could not pick files"),
			);
		}
	}, [onError, platform.crypto, platform.files]);

	const removeFile = useCallback(
		(id: string): void => {
			setPendingFiles((current) => {
				const target = current.find((item) => item.id === id);
				if (target !== undefined) {
					platform.files.revokeObjectUrl(target.blobUrl);
				}
				const next = current.filter((item) => item.id !== id);
				filesRef.current = next;
				return next;
			});
		},
		[platform.files],
	);

	const clearPendingFiles = useCallback((): void => {
		setPendingFiles([]);
		filesRef.current = [];
	}, []);

	return { pendingFiles, pickFiles, removeFile, clearPendingFiles };
}

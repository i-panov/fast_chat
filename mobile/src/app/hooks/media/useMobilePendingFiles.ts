import type { PendingFileForSend } from "@fastchat/shared/chat/messageSender";
import { DEFAULT_MAX_FILE_BYTES } from "@fastchat/shared/config/serverConfig";
import { getFileType } from "@fastchat/shared/utils/files";
import { File as ExpoFile } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { useCallback, useEffect, useRef, useState } from "react";
import { translate } from "../../../i18n/store.ts";
import { MobileFileBlob } from "../../../platform/mobileFile.ts";
import type { MobilePlatform } from "../../../platform/runtime.ts";

const MAX_PENDING_FILES = 10;
const DEFAULT_MIME = "application/octet-stream";

export type AttachmentPickKind = "file" | "photo" | "video" | "audio";

function mimeForName(name: string, fallback: string): string {
	const lower = name.toLowerCase();
	if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
	if (lower.endsWith(".png")) return "image/png";
	if (lower.endsWith(".gif")) return "image/gif";
	if (lower.endsWith(".webp")) return "image/webp";
	if (lower.endsWith(".mp4")) return "video/mp4";
	if (lower.endsWith(".mov")) return "video/quicktime";
	if (lower.endsWith(".mp3")) return "audio/mpeg";
	if (lower.endsWith(".m4a")) return "audio/mp4";
	if (lower.endsWith(".ogg")) return "audio/ogg";
	return fallback;
}

export function useMobilePendingFiles(
	platform: MobilePlatform,
	onError?: (message: string) => void,
) {
	const [pendingFiles, setPendingFiles] = useState<PendingFileForSend[]>([]);
	const filesRef = useRef(pendingFiles);
	useEffect(() => {
		filesRef.current = pendingFiles;
	}, [pendingFiles]);

	const appendLocalFiles = useCallback(
		(items: Array<{ uri: string; name: string; mimeType: string }>): void => {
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
			for (const item of items.slice(0, remaining)) {
				const expoFile = new ExpoFile(item.uri);
				const size = expoFile.size;
				if (size > DEFAULT_MAX_FILE_BYTES) {
					onError?.(
						translate("File is too large: {{name}}", { name: item.name }),
					);
					continue;
				}
				const mimeType = item.mimeType || DEFAULT_MIME;
				const blob = new MobileFileBlob(
					expoFile,
					item.name,
					mimeType,
				) as unknown as Blob;
				added.push({
					id: platform.crypto.randomUUID(),
					file: blob,
					blobUrl: platform.files.createObjectUrl(blob),
					originalName: item.name,
					size: expoFile.size,
					mimeType,
					fileType: getFileType(mimeType),
					encrypted: true,
					localUri: expoFile.uri,
				} as PendingFileForSend);
			}
			if (added.length > 0) {
				setPendingFiles((current) => [...current, ...added]);
				filesRef.current = [...filesRef.current, ...added];
			}
		},
		[onError, platform.crypto, platform.files],
	);

	const addLocalFiles = useCallback(
		async (
			items: Array<{ uri: string; name: string; mimeType: string }>,
		): Promise<void> => {
			appendLocalFiles(items);
		},
		[appendLocalFiles],
	);

	const pickFiles = useCallback(
		async (kind: AttachmentPickKind = "file"): Promise<void> => {
			try {
				const remaining = MAX_PENDING_FILES - filesRef.current.length;
				if (remaining <= 0) {
					onError?.(
						translate("You can attach up to {{count}} files", {
							count: MAX_PENDING_FILES,
						}),
					);
					return;
				}
				const picked: Array<{
					file: ExpoFile;
					name: string;
					type: string;
				}> = [];
				if (kind === "photo" || kind === "video") {
					// System gallery/photo picker (ACTION_PICK_IMAGES on
					// Android), not the generic document picker.
					const result = await ImagePicker.launchImageLibraryAsync({
						mediaTypes: [kind === "photo" ? "images" : "videos"],
						allowsMultipleSelection: true,
						selectionLimit: remaining,
						quality: 1,
					});
					if (result.canceled) return;
					for (const asset of result.assets.slice(0, remaining)) {
						const name =
							asset.fileName ??
							`${kind === "photo" ? "photo" : "video"}-${Date.now()}.${
								kind === "photo" ? "jpg" : "mp4"
							}`;
						const mimeType =
							asset.mimeType ??
							mimeForName(name, kind === "photo" ? "image/jpeg" : "video/mp4");
						picked.push({
							file: new ExpoFile(asset.uri),
							name,
							type: mimeType,
						});
					}
				} else {
					const mimeTypes = kind === "audio" ? "audio/*" : "*/*";
					const result = await ExpoFile.pickFileAsync({
						multipleFiles: true,
						mimeTypes,
					});
					if (result.canceled) return;
					for (const expoFile of result.result.slice(0, remaining)) {
						const name = expoFile.name || `file-${Date.now()}`;
						picked.push({
							file: expoFile,
							name,
							type: expoFile.type || mimeForName(name, DEFAULT_MIME),
						});
					}
				}

				appendLocalFiles(
					picked.map((item) => ({
						uri: item.file.uri,
						name: item.name,
						mimeType: item.type || DEFAULT_MIME,
					})),
				);
			} catch (err) {
				onError?.(
					err instanceof Error
						? err.message
						: translate("Could not pick files"),
				);
			}
		},
		[appendLocalFiles, onError],
	);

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

	return {
		pendingFiles,
		pickFiles,
		addLocalFiles,
		removeFile,
		clearPendingFiles,
	};
}

import { File as ExpoFile } from "expo-file-system";
import { Share } from "react-native";
import { FastChatDownloadsNative } from "../../modules/fastchat-unified-push/index.ts";

function inferredMime(uri: string, hint: string | undefined): string {
	const match = /\.([A-Za-z0-9]{1,8})(?:[?#].*)?$/.exec(uri);
	const extension = match === null ? "" : match[1].toLowerCase();
	const map: Record<string, string> = {
		pdf: "application/pdf",
		txt: "text/plain",
		md: "text/markdown",
		csv: "text/csv",
		json: "application/json",
		zip: "application/zip",
		rar: "application/vnd.rar",
		"7z": "application/x-7z-compressed",
		doc: "application/msword",
		docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		xls: "application/vnd.ms-excel",
		xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
		ppt: "application/vnd.ms-powerpoint",
		pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
		apk: "application/vnd.android.package-archive",
		jpg: "image/jpeg",
		jpeg: "image/jpeg",
		png: "image/png",
		gif: "image/gif",
		webp: "image/webp",
		mp3: "audio/mpeg",
		m4a: "audio/mp4",
		wav: "audio/wav",
		ogg: "audio/ogg",
		mp4: "video/mp4",
		webm: "video/webm",
		html: "text/html",
		htm: "text/html",
	};
	// Extension wins over the server-sniffed MIME: APK/DOCX/XLSX/PPTX are ZIP
	// containers and the server stores them as application/zip, which would
	// bypass the Android package installer / Office handlers.
	if (extension !== "" && map[extension] !== undefined) {
		return map[extension];
	}
	const clean = (hint ?? "").split(";")[0].trim();
	if (clean !== "" && clean !== "application/octet-stream" && clean !== "*/*") {
		return clean;
	}
	return "*/*";
}

export async function openLocalFile(
	uri: string,
	mimeHint?: string,
): Promise<boolean> {
	const mime = inferredMime(uri, mimeHint);
	// Prefer expo-file-system's own provider: it exposes the whole cache root
	// and was the path that worked before the custom FastChatFileProvider got
	// restricted to fastchat-attachments/. Fall back to the native bridge when
	// expo's preview cannot resolve a handler.
	try {
		const local = new ExpoFile(uri);
		if (local.exists) {
			await local.preview({ mimeType: mime === "*/*" ? undefined : mime });
			return true;
		}
	} catch {
		// Try the native intent bridge below.
	}
	if (FastChatDownloadsNative !== null) {
		try {
			return await FastChatDownloadsNative.openFile(uri, mime);
		} catch {
			return false;
		}
	}
	return false;
}

export async function shareLocalFiles(
	uris: string[],
	mimeHints: (string | undefined)[],
	title: string,
): Promise<boolean> {
	if (uris.length === 0) return false;
	if (FastChatDownloadsNative !== null) {
		try {
			const shared = await FastChatDownloadsNative.shareFiles(
				uris,
				uris.map((uri, index) => inferredMime(uri, mimeHints[index])),
				title,
			);
			if (shared) return true;
		} catch {
			// Fall through to the React Native share sheet below.
		}
	}
	try {
		await Share.share({ url: uris[0], message: title });
		return true;
	} catch {
		return false;
	}
}

export function showDownloadNotificationProgress(
	key: string,
	title: string,
	text: string,
	progress: number,
	indeterminate: boolean,
): void {
	FastChatDownloadsNative?.showDownloadProgress(
		key,
		title,
		text,
		progress,
		indeterminate,
	);
}

export function completeDownloadNotification(
	key: string,
	title: string,
	text: string,
	uri: string,
	mimeType: string | undefined,
): void {
	FastChatDownloadsNative?.completeDownload(
		key,
		title,
		text,
		uri,
		inferredMime(uri, mimeType),
	);
}

export function hideDownloadNotification(key: string): void {
	FastChatDownloadsNative?.hideDownload(key);
}

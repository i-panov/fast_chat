import type { FilesPort } from "@fastchat/shared/ports/platform";
import { File as ExpoFile } from "expo-file-system";
import { fileUriOf, MobileFileBlob } from "./mobileFile.ts";

class MobileFile extends Blob {
	readonly name: string;

	constructor(blob: Blob, name: string, mimeType: string) {
		super([blob], { type: mimeType });
		this.name = name;
	}
}

const objectUrls = new Map<string, Blob>();
let objectUrlCounter = 0;

// Mobile Blob is not addressable by the browser ObjectURL API. Keep an
// in-process registry so previews work synchronously; UI image adapters call
// resolveMobileObjectUrl(url) and render the Blob directly.
export const mobileFiles: FilesPort = {
	createFile(blob, name, mimeType) {
		const uri = fileUriOf(blob);
		if (uri !== null) {
			// File-backed blob (Expo File / MobileFileBlob): keep the uri so
			// React Native FormData can upload it from disk.
			return new MobileFileBlob(
				new ExpoFile(uri),
				name,
				mimeType,
			) as unknown as File;
		}
		return new MobileFile(blob, name, mimeType) as File;
	},
	createObjectUrl(blob) {
		objectUrlCounter += 1;
		const url = `blob:fastchat-mobile/${objectUrlCounter}`;
		objectUrls.set(url, blob);
		return url;
	},
	revokeObjectUrl(url) {
		objectUrls.delete(url);
	},
};

export function resolveMobileObjectUrl(url: string): Blob | undefined {
	return objectUrls.get(url);
}

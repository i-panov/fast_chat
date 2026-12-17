import { File as ExpoFile } from "expo-file-system";
import type { MobilePlatform } from "../platform/runtime.ts";

const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

// Uses the built-in system file picker from expo-file-system (no extra picker
// dependency). Returns a FilesPort-compatible File ready for uploadFile().
export async function pickImageFile(
	platform: MobilePlatform,
): Promise<File | null> {
	const result = await ExpoFile.pickFileAsync({
		multipleFiles: false,
		mimeTypes: "image/*",
	});
	if (result.canceled) return null;
	const picked = result.result;
	const mimeType = picked.type || "image/jpeg";
	if (!mimeType.startsWith("image/")) {
		throw new Error("Selected file is not an image");
	}
	if (picked.size > MAX_AVATAR_BYTES) {
		throw new Error("Image is too large (max 5 MB)");
	}
	const buffer = await picked.arrayBuffer();
	const blob = new Blob([buffer], { type: mimeType });
	return platform.files.createFile(blob, picked.name, mimeType);
}

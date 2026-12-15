import type { FileInfo } from "../types/api.ts";
import { request } from "./client.ts";

export function uploadFile(
	token: string,
	file: File,
	plaintextHash?: string,
	encrypted = false,
) {
	const formData = new FormData();
	formData.append("file", file);
	// The plaintext hash lets the server deduplicate encrypted files without
	// ever seeing the plaintext. Required when encrypted is true.
	if (plaintextHash !== undefined) {
		formData.append("hash", plaintextHash);
	}
	if (encrypted) {
		formData.append("encrypted", "true");
	}

	return request<{ file: FileInfo }>("/api/files/upload", token, {
		method: "POST",
		body: formData,
	});
}

// fileExistsByHash checks whether the server already has a file with the
// given plaintext hash. The client calls this before uploading to skip the
// upload entirely when the file content is already stored.
export async function fileExistsByHash(
	token: string,
	hash: string,
): Promise<boolean> {
	const res = await request<{ exists: boolean }>(
		`/api/files/exists?hash=${encodeURIComponent(hash)}`,
		token,
	);

	return res.exists;
}

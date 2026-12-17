import { pendingBlobsRepo } from "../repositories.ts";
import type { PreparedFile } from "./chat-encrypt.ts";
import type { FileMeta } from "./crypto.ts";
import type { FileKey } from "./file-crypto.ts";

// buildFileMaps indexes prepared files for encryption and upload:
// fileKeys/fileMeta by plaintext hash for the encrypted content, fileHashes
// for server-side dedup, uploadClientIds for the outbox. Same-byte files
// share one fileMeta entry (last wins): identical bytes are interchangeable
// on the wire, so a renamed duplicate shows one of the names.
export function buildFileMaps(prepared: PreparedFile[]): {
	fileKeys: Record<string, FileKey>;
	fileMeta: Record<string, FileMeta>;
	fileHashes: string[];
	uploadClientIds: string[];
} {
	const fileKeys: Record<string, FileKey> = {};
	const fileMeta: Record<string, FileMeta> = {};
	// The encrypted content indexes keys/meta by plaintext hash only, so a
	// hash cannot represent one plaintext and one encrypted attachment at
	// once (the plaintext copy would inherit the encrypted key). Preparation
	// rejects that batch; keep a defensive check for other callers.
	const encryptedByHash = new Map<string, boolean>();
	for (const p of prepared) {
		const isEncrypted = p.fileKey !== undefined;
		const previous = encryptedByHash.get(p.plaintextHash);
		if (previous !== undefined && previous !== isEncrypted) {
			throw new Error(
				"conflicting encrypted and plaintext attachments for the same file hash",
			);
		}
		encryptedByHash.set(p.plaintextHash, isEncrypted);
		if (p.fileKey !== undefined) fileKeys[p.plaintextHash] = p.fileKey;
		if (p.fileMeta !== undefined) fileMeta[p.plaintextHash] = p.fileMeta;
	}
	return {
		fileKeys,
		fileMeta,
		fileHashes: [
			...new Set(
				prepared.filter((p) => p.onServer).map((p) => p.plaintextHash),
			),
		],
		uploadClientIds: prepared
			.filter((p) => !p.onServer && p.duplicate !== true)
			.map((p) => p.clientId),
	};
}

// dropPreparedBlobs deletes the staged blobs of prepared files that still
// need uploading (used when encryption is skipped or fails).
export async function dropPreparedBlobs(
	prepared: PreparedFile[],
): Promise<void> {
	const ids = prepared
		.filter((p) => !p.onServer && p.duplicate !== true)
		.map((p) => p.clientId);
	if (ids.length > 0) {
		await pendingBlobsRepo.deleteMany(ids);
	}
}

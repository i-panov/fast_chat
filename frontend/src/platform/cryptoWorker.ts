import {
	decryptFileBlobLocal,
	encryptFileBlobLocal,
	hashAndEncryptFileBlobLocal,
	hashBlobLocal,
} from "@fastchat/shared/e2ee/file-crypto";
import { configureShared } from "@fastchat/shared/runtime";
import type { FileKey } from "@fastchat/shared/types/api";
import { webCrypto } from "./crypto.ts";

// The worker only needs crypto primitives; shared file-crypto resolves them
// through this port and never touches IndexedDB/UI state.
configureShared({ crypto: webCrypto });

type WorkerRequest =
	| { id: number; op: "hash"; blob: Blob }
	| { id: number; op: "encrypt"; blob: Blob; fileKey: FileKey }
	| { id: number; op: "encryptOnly"; blob: Blob; fileKey: FileKey }
	| {
			id: number;
			op: "decrypt";
			blob: Blob;
			fileKey: FileKey;
			mimeType?: string;
	  };

interface WorkerScope {
	onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
	postMessage(message: unknown): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event) => {
	const request = event.data;
	void (async () => {
		try {
			let result: unknown;
			if (request.op === "hash") {
				result = await hashBlobLocal(request.blob);
			} else if (request.op === "encrypt") {
				result = await hashAndEncryptFileBlobLocal(
					request.blob,
					request.fileKey,
				);
			} else if (request.op === "encryptOnly") {
				result = await encryptFileBlobLocal(
					request.blob,
					request.fileKey,
				);
			} else {
				result = await decryptFileBlobLocal(
					request.blob,
					request.fileKey,
					request.mimeType,
				);
			}
			scope.postMessage({ id: request.id, ok: true, result });
		} catch (error) {
			scope.postMessage({
				id: request.id,
				ok: false,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	})();
};

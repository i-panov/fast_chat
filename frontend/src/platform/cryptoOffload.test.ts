import {
	decryptFileBlob,
	generateFileKey,
	hashAndEncryptFileBlob,
	hashBlob,
} from "@fastchat/shared/e2ee/file-crypto";
import { describe, expect, it, vi } from "vitest";
import { webCrypto } from "./crypto.ts";
import { withFileCryptoOffload } from "./cryptoOffload.ts";

describe("file crypto worker offload", () => {
	it("falls back to the local streaming implementation without Worker", async () => {
		const originalWorker = globalThis.Worker;
		// jsdom has no Worker, and this explicitly covers browsers where the
		// module worker cannot start.
		vi.stubGlobal("Worker", undefined);
		try {
			expect(typeof globalThis.Worker).toBe("undefined");
			const port = withFileCryptoOffload(webCrypto);
			const blob = new Blob([new Uint8Array([1, 2, 3, 4, 5])]);
			const expectedHash = await hashBlob(blob);

			const fileKey = await generateFileKey();
			const encrypted = await port.hashAndEncryptFileBlob?.(blob, fileKey);
			if (encrypted === undefined) {
				throw new Error("offload port is missing optional file methods");
			}
			expect(encrypted.plaintextHash).toBe(expectedHash);
			expect(await port.hashBlob?.(blob)).toBe(expectedHash);
			const ciphertextOnly = await port.encryptFileBlob?.(blob, fileKey);
			expect(ciphertextOnly).toBeDefined();
			const onlyPlain = await decryptFileBlob(
				ciphertextOnly ?? new Blob(),
				fileKey,
			);
			expect(new Uint8Array(await onlyPlain.arrayBuffer())).toEqual(
				new Uint8Array([1, 2, 3, 4, 5]),
			);

			const decrypted = await port.decryptFileBlob?.(
				encrypted.ciphertext,
				fileKey,
				"application/octet-stream",
			);
			if (decrypted === undefined) {
				throw new Error("offload port is missing decryptFileBlob");
			}
			expect(decrypted.type).toBe("application/octet-stream");
			expect(new Uint8Array(await decrypted.arrayBuffer())).toEqual(
				new Uint8Array([1, 2, 3, 4, 5]),
			);

			// The shared wrappers consult the configured offload port too.
			const roundtrip = await hashAndEncryptFileBlob(blob, fileKey);
			const plain = await decryptFileBlob(
				roundtrip.ciphertext,
				fileKey,
				"text/plain",
			);
			expect(roundtrip.plaintextHash).toBe(expectedHash);
			expect(plain.type).toBe("text/plain");
		} finally {
			if (originalWorker === undefined) {
				vi.unstubAllGlobals();
			} else {
				globalThis.Worker = originalWorker;
			}
		}
	});
});

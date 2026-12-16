import { generateFileKey } from "@fastchat/shared/e2ee/file-crypto";
import { describe, expect, it, vi } from "vitest";
import { webCrypto } from "./crypto.ts";
import { withFileCryptoOffload } from "./cryptoOffload.ts";

describe("file crypto worker offload transport", () => {
	it("posts operations to the worker and resolves its replies", async () => {
		const requests: string[] = [];
		class FakeWorker {
			onmessage: ((event: MessageEvent) => void) | null = null;
			onerror: (() => void) | null = null;
			onmessageerror: (() => void) | null = null;

			postMessage(request: { id: number; op: string }) {
				requests.push(request.op);
				const result =
					request.op === "hash"
						? "worker-hash"
						: request.op === "encrypt"
							? {
									plaintextHash: "worker-hash",
									ciphertext: new Blob([new Uint8Array([9])]),
								}
							: request.op === "encryptOnly"
								? new Blob([new Uint8Array([8])])
								: new Blob([new Uint8Array([7])], { type: "text/plain" });
				queueMicrotask(() =>
					this.onmessage?.({
						data: { id: request.id, ok: true, result },
					} as MessageEvent),
				);
			}

			terminate() {}
		}

		vi.stubGlobal("Worker", FakeWorker);
		try {
			const port = withFileCryptoOffload(webCrypto);
			const blob = new Blob([new Uint8Array([1, 2, 3])]);
			expect(await port.hashBlob?.(blob)).toBe("worker-hash");
			const key = await generateFileKey();
			const encrypted = await port.hashAndEncryptFileBlob?.(blob, key);
			expect(encrypted?.plaintextHash).toBe("worker-hash");
			const ciphertextOnly = await port.encryptFileBlob?.(blob, key);
			expect(ciphertextOnly).toBeInstanceOf(Blob);
			const decrypted = await port.decryptFileBlob?.(blob, key, "text/plain");
			expect(decrypted?.type).toBe("text/plain");
			expect(requests).toEqual([
				"hash",
				"encrypt",
				"encryptOnly",
				"decrypt",
			]);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

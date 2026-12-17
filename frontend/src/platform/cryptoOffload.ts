import {
	decryptFileBlobLocal,
	encryptFileBlobLocal,
	hashAndEncryptFileBlobLocal,
	hashBlobLocal,
} from "@fastchat/shared/e2ee/file-crypto";
import type { CryptoPort } from "@fastchat/shared/ports/crypto";
import type { FileKey } from "@fastchat/shared/types/api";

// Worker offload for chunked file hashing/encryption/decryption. If the
// environment has no Worker (tests, old browsers, CSP-blocked worker), every
// operation falls back to the same streaming implementation on the caller
// thread. Operation errors reported by the worker are propagated; only worker
// startup/transport failure triggers the local fallback.

interface WorkerRequest {
	id: number;
	op: "hash" | "encrypt" | "encryptOnly" | "decrypt";
	blob: Blob;
	fileKey?: FileKey;
	mimeType?: string;
}

interface WorkerReply {
	id: number;
	ok: boolean;
	result?: unknown;
	error?: string;
}

const WORKER_UNAVAILABLE_MESSAGE = "crypto worker unavailable";

class WorkerUnavailableError extends Error {}

const pending = new Map<
	number,
	{ resolve: (value: unknown) => void; reject: (reason: unknown) => void }
>();
let worker: Worker | null = null;
let workerUnavailable = false;
let nextId = 1;

function rejectPending(reason: Error): void {
	for (const entry of pending.values()) entry.reject(reason);
	pending.clear();
}

function markWorkerUnavailable(): void {
	workerUnavailable = true;
	if (worker !== null) {
		worker.terminate();
		worker = null;
	}
	rejectPending(new WorkerUnavailableError(WORKER_UNAVAILABLE_MESSAGE));
}

function getWorker(): Worker | null {
	if (workerUnavailable || typeof Worker === "undefined") return null;
	if (worker !== null) return worker;
	try {
		const created = new Worker(new URL("./cryptoWorker.ts", import.meta.url), {
			type: "module",
		});
		created.onmessage = (event: MessageEvent<WorkerReply>) => {
			const reply = event.data;
			const entry = pending.get(reply.id);
			if (entry === undefined) return;
			pending.delete(reply.id);
			if (reply.ok) {
				entry.resolve(reply.result);
			} else {
				entry.reject(new Error(reply.error ?? "crypto worker failed"));
			}
		};
		created.onerror = () => markWorkerUnavailable();
		created.onmessageerror = () => markWorkerUnavailable();
		worker = created;
		return created;
	} catch {
		workerUnavailable = true;
		return null;
	}
}

function requestWorker<T>(request: Omit<WorkerRequest, "id">): Promise<T> {
	const active = getWorker();
	if (active === null) {
		return Promise.reject(
			new WorkerUnavailableError(WORKER_UNAVAILABLE_MESSAGE),
		);
	}
	return new Promise<T>((resolve, reject) => {
		const id = nextId++;
		pending.set(id, {
			resolve: (value) => resolve(value as T),
			reject,
		});
		try {
			active.postMessage({ ...request, id });
		} catch {
			pending.delete(id);
			markWorkerUnavailable();
			reject(new WorkerUnavailableError(WORKER_UNAVAILABLE_MESSAGE));
		}
	});
}

async function offloadOrLocal<T>(
	request: Omit<WorkerRequest, "id">,
	local: () => Promise<T>,
): Promise<T> {
	try {
		return await requestWorker<T>(request);
	} catch (error) {
		if (error instanceof WorkerUnavailableError) return local();
		throw error;
	}
}

export function withFileCryptoOffload(base: CryptoPort): CryptoPort {
	return {
		...base,
		hashBlob(blob) {
			return offloadOrLocal({ op: "hash", blob }, () => hashBlobLocal(blob));
		},
		hashAndEncryptFileBlob(blob, fileKey) {
			return offloadOrLocal({ op: "encrypt", blob, fileKey }, () =>
				hashAndEncryptFileBlobLocal(blob, fileKey),
			);
		},
		encryptFileBlob(blob, fileKey) {
			return offloadOrLocal({ op: "encryptOnly", blob, fileKey }, () =>
				encryptFileBlobLocal(blob, fileKey),
			);
		},
		decryptFileBlob(blob, fileKey, mimeType) {
			return offloadOrLocal({ op: "decrypt", blob, fileKey, mimeType }, () =>
				decryptFileBlobLocal(blob, fileKey, mimeType),
			);
		},
	};
}

import { File as ExpoFile, Paths } from "expo-file-system";

export interface BlobLike {
	readonly uri: string;
	readonly name: string;
	readonly type: string;
	readonly size: number;
	arrayBuffer(): Promise<ArrayBuffer>;
	slice(start?: number, end?: number, contentType?: string): Blob;
}

export function fileUriOf(blob: Blob): string | null {
	if (typeof blob !== "object" || blob === null) return null;
	const record = blob as unknown as { uri?: unknown };
	return typeof record.uri === "string" && record.uri !== ""
		? record.uri
		: null;
}

// File/Blob compatible wrapper around an on-disk file. React Native's Blob
// cannot be built from ArrayBuffer/Uint8Array, and FormData uploads binary
// parts via { uri, name, type }; this wrapper gives shared code a Blob-like
// object while letting RN upload the backing file straight from disk.
export class MobileFileBlob implements BlobLike {
	readonly uri: string;
	readonly name: string;
	readonly type: string;

	constructor(file: ExpoFile, name: string, type: string) {
		this.uri = file.uri;
		this.name = name;
		this.type = type;
	}

	get size(): number {
		return new ExpoFile(this.uri).size ?? 0;
	}

	async arrayBuffer(): Promise<ArrayBuffer> {
		return new ExpoFile(this.uri).arrayBuffer();
	}

	async text(): Promise<string> {
		return new ExpoFile(this.uri).text();
	}

	async bytes(): Promise<Uint8Array> {
		return new ExpoFile(this.uri).bytes();
	}

	slice(start?: number, end?: number, contentType?: string): Blob {
		// Used only by in-memory fallbacks for small chunks; reads the slice
		// from disk through a FileHandle instead of loading the whole file.
		const file = new ExpoFile(this.uri);
		const total = file.size ?? 0;
		const from = Math.max(0, start ?? 0);
		const to = end === undefined ? total : Math.max(from, Math.min(end, total));
		let promise: Promise<ArrayBuffer> | null = null;
		const read = (): Promise<ArrayBuffer> => {
			if (promise === null) {
				promise = (async () => {
					const handle = file.open();
					try {
						if (handle.offset !== null) {
							handle.offset = from;
						}
						const bytes = await handle.readBytes(to - from);
						const copy = new Uint8Array(bytes.length);
						copy.set(bytes);
						return copy.buffer;
					} finally {
						handle.close();
					}
				})();
			}
			return promise;
		};
		return {
			size: to - from,
			type: contentType ?? "",
			arrayBuffer: read,
			slice: () => {
				throw new Error("nested slice is not supported");
			},
		} as unknown as Blob;
	}
}

export function writeBytesToCacheFile(
	bytes: Uint8Array,
	name: string,
	type: string,
): MobileFileBlob {
	const file = new ExpoFile(Paths.cache, name);
	if (file.exists) file.delete();
	file.create({ overwrite: true });
	file.writeSync(bytes);
	return new MobileFileBlob(file, name, type);
}

export const documentDirectory = "file:///tmp/";
export const cacheDirectory = "file:///tmp/cache/";
export const Paths = {
	cache: "file:///tmp/cache/",
	document: "file:///tmp/",
};
export const FileMode = {
	ReadWrite: "rw",
	ReadOnly: "r",
	WriteOnly: "w",
};
export async function getInfoAsync(): Promise<{
	exists: boolean;
	size?: number;
}> {
	return { exists: false };
}
export async function readAsStringAsync(): Promise<string> {
	return "";
}
export async function writeAsStringAsync(): Promise<void> {}
export async function deleteAsync(): Promise<void> {}
export async function makeDirectoryAsync(): Promise<void> {}

const files = new Map<string, Uint8Array>();

export class File {
	static async downloadFileAsync(): Promise<never> {
		throw new Error("download not available in tests");
	}
	uri: string;
	constructor(...parts: unknown[]) {
		this.uri = parts
			.map((part) => {
				if (typeof part === "string") return part;
				if (part !== null && typeof part === "object") {
					const record = part as { uri?: string };
					if (typeof record.uri === "string") return record.uri;
				}
				return String(part);
			})
			.join("")
			.replace(/\/+/g, "/")
			.replace("file:/", "file:///");
	}
	get exists(): boolean {
		return files.has(this.uri);
	}
	get size(): number | null {
		return files.get(this.uri)?.length ?? null;
	}
	create(): void {
		if (!files.has(this.uri)) files.set(this.uri, new Uint8Array(0));
	}
	writeSync(bytes: Uint8Array): void {
		files.set(this.uri, new Uint8Array(bytes));
	}
	async write(bytes: Uint8Array): Promise<void> {
		files.set(this.uri, new Uint8Array(bytes));
	}
	delete(): void {
		files.delete(this.uri);
	}
	async arrayBuffer(): Promise<ArrayBuffer> {
		const bytes = files.get(this.uri) ?? new Uint8Array(0);
		return new Uint8Array(bytes).buffer;
	}
	async text(): Promise<string> {
		return new TextDecoder().decode(files.get(this.uri) ?? new Uint8Array(0));
	}
	async bytes(): Promise<Uint8Array> {
		return files.get(this.uri) ?? new Uint8Array(0);
	}
	open() {
		const fileUri = this.uri;
		let offset = 0;
		return {
			get offset() {
				return offset;
			},
			set offset(next: number) {
				offset = next;
			},
			async readBytes(length: number): Promise<Uint8Array> {
				const data = files.get(fileUri) ?? new Uint8Array(0);
				const out = data.slice(offset, offset + length);
				offset += out.length;
				return out;
			},
			async writeBytes(bytes: Uint8Array): Promise<void> {
				const existing = files.get(fileUri) ?? new Uint8Array(0);
				const next = new Uint8Array(
					Math.max(existing.length, offset + bytes.length),
				);
				next.set(existing);
				next.set(bytes, offset);
				offset += bytes.length;
				files.set(fileUri, next);
			},
			close(): void {},
		};
	}
}
export const FileSystem = {
	documentDirectory,
	cacheDirectory,
	getInfoAsync,
	readAsStringAsync,
	writeAsStringAsync,
	deleteAsync,
	makeDirectoryAsync,
};
export default FileSystem;

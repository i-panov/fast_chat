// Minimal host surface used by the shared package. It is deliberately small
// and declared here instead of pulling DOM or Node libs: both the web host
// and the future React Native host provide these standard primitives
// (fetch/Headers/FormData/Blob/File, timers, console, structuredClone).
// Everything platform-specific must go through src/ports.

type HeadersInit =
	| Headers
	| ReadonlyArray<ReadonlyArray<string>>
	| Record<string, string | undefined>;

type BlobPart = ArrayBuffer | ArrayBufferView | Blob | string;
type BodyInit = Blob | FormData | string;

declare class Headers {
	constructor(init?: HeadersInit);
	forEach(callback: (value: string, name: string) => void): void;
	has(name: string): boolean;
	get(name: string): string | null;
}

declare class FormData {
	append(name: string, value: unknown, filename?: string): void;
}

declare class URL {
	constructor(input: string, base?: string);
	readonly origin: string;
	readonly protocol: string;
}

declare class URLSearchParams {
	constructor(
		init?:
			| string
			| Record<string, string>
			| ReadonlyArray<readonly [string, string]>,
	);
	set(name: string, value: string): void;
	toString(): string;
}

declare class Blob {
	constructor(parts?: BlobPart[], options?: { type?: string });
	readonly size: number;
	readonly type: string;
	arrayBuffer(): Promise<ArrayBuffer>;
	slice(start?: number, end?: number, contentType?: string): Blob;
	text(): Promise<string>;
}

declare class File extends Blob {
	constructor(
		fileBits: BlobPart[],
		fileName: string,
		options?: { type?: string },
	);
	readonly name: string;
}

interface Response {
	readonly status: number;
	readonly ok: boolean;
	readonly headers: { get(name: string): string | null };
	blob(): Promise<Blob>;
	json(): Promise<unknown>;
	text(): Promise<string>;
}

interface RequestInit {
	method?: string;
	headers?: HeadersInit;
	body?: BodyInit | null;
	signal?: AbortSignal;
	keepalive?: boolean;
}

interface AbortSignal {
	readonly aborted: boolean;
}

declare class AbortController {
	readonly signal: AbortSignal;
	abort(): void;
}

declare function fetch(input: string, init?: RequestInit): Promise<Response>;
declare function setTimeout(handler: () => void, timeout?: number): number;
declare function clearTimeout(id?: number): void;
declare function setInterval(handler: () => void, timeout?: number): number;
declare function clearInterval(id?: number): void;
declare const console: {
	warn(...args: unknown[]): void;
	error(...args: unknown[]): void;
};
declare function structuredClone<T>(value: T): T;

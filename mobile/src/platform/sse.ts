import { apiUrl } from "@fastchat/shared/api/runtime";
import type {
	SseSocket,
	SseTransportPort,
} from "@fastchat/shared/ports/platform";
import { utf8Decode } from "@fastchat/shared/utils/utf8";

type Listener = (data: string) => void;

const NEWLINE = 10;

function findEventBoundary(bytes: number[]): number {
	for (let i = 0; i + 1 < bytes.length; i += 1) {
		if (bytes[i] !== NEWLINE) continue;
		if (bytes[i + 1] === NEWLINE) return i;
		if (bytes[i + 1] === 13 && bytes[i + 2] === NEWLINE) return i;
	}
	return -1;
}

function parseEventBlock(
	block: Uint8Array,
	emit: (event: string, data: string) => void,
): void {
	const text = utf8Decode(block);
	let event = "message";
	const dataLines: string[] = [];
	for (const rawLine of text.split("\n")) {
		const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
		if (line === "" || line.startsWith(":")) continue;
		const colon = line.indexOf(":");
		const field = colon === -1 ? line : line.slice(0, colon);
		let value = colon === -1 ? "" : line.slice(colon + 1);
		if (value.startsWith(" ")) value = value.slice(1);
		if (field === "event") event = value;
		else if (field === "data") dataLines.push(value);
	}
	if (dataLines.length > 0) emit(event, dataLines.join("\n"));
}

// The mobile client must not keep its SSE stream open while the app is in
// the background: the server treats any open SSE connection as an online
// session and skips Unified Push for it, so backgrounded notifications would
// never reach ntfy. Stopping the stream on background marks the session
// offline; resuming reconnects and catches up through sync.
export interface SseLifecycleTarget {
	start(token: string): void;
	stop(): void;
}

export function applyAppStateToSse(
	next: string,
	transport: SseLifecycleTarget,
	token: string,
	sync: () => void,
): void {
	if (next === "active") {
		transport.start(token);
		sync();
		return;
	}
	transport.stop();
}

export interface MobileSseOptions {
	fetch?: typeof fetch;
	urlBuilder?: (path: string) => string;
}

// React Native has no EventSource. This transport runs the same SSE protocol
// over fetch + a streaming response body and feeds SseTransportController.
export function createFetchSseTransport(
	options: MobileSseOptions = {},
): SseTransportPort {
	const fetchImpl =
		options.fetch ?? ((input, init) => globalThis.fetch(input, init));
	const buildUrl = options.urlBuilder ?? apiUrl;

	return {
		connect(path) {
			const controller = new AbortController();
			const listeners = new Map<string, Set<Listener>>();
			let openHandler: (() => void) | null = null;
			let errorHandler: (() => void) | null = null;
			let readyState: "connecting" | "open" | "closed" = "connecting";

			const emitRaw = (event: string, data: string) => {
				for (const listener of listeners.get(event) ?? []) listener(data);
			};

			const run = async () => {
				try {
					const response = await fetchImpl(buildUrl(path), {
						headers: { Accept: "text/event-stream" },
						signal: controller.signal,
					});
					if (!response.ok) throw new Error(`SSE HTTP ${response.status}`);
					const body = response.body as {
						getReader?: () => {
							read(): Promise<{ done: boolean; value?: Uint8Array }>;
						};
					} | null;
					if (body === null || body.getReader === undefined) {
						throw new Error("SSE response body has no stream reader");
					}
					readyState = "open";
					openHandler?.();
					const reader = body.getReader();
					let pending: number[] = [];
					for (;;) {
						const chunk = await reader.read();
						if (chunk.done) break;
						if (chunk.value === undefined) continue;
						pending = [...pending, ...chunk.value];
						for (;;) {
							const boundary = findEventBoundary(pending);
							if (boundary === -1) break;
							let next = boundary + 1;
							if (pending[next] === 13 && pending[next + 1] === NEWLINE)
								next += 2;
							else if (pending[next] === NEWLINE) next += 1;
							if (pending[next] === NEWLINE) next += 1;
							const block = Uint8Array.from(pending.slice(0, boundary));
							pending = pending.slice(next);
							parseEventBlock(block, emitRaw);
						}
					}
					readyState = "closed";
					errorHandler?.();
				} catch {
					if (readyState === "closed") return;
					readyState = "closed";
					errorHandler?.();
				}
			};

			void run();

			return {
				addEventListener(event, handler) {
					const set = listeners.get(event) ?? new Set();
					set.add(handler);
					listeners.set(event, set);
				},
				onOpen(handler) {
					openHandler = handler;
				},
				onError(handler) {
					errorHandler = handler;
				},
				isClosed() {
					return readyState === "closed";
				},
				isConnecting() {
					return readyState === "connecting";
				},
				close() {
					readyState = "closed";
					controller.abort();
				},
			};
		},
	};
}

export type { SseSocket };
export { parseEventBlock };

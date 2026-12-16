import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SseSocket } from "../ports/platform.ts";
import { configureShared, resetShared } from "../runtime.ts";

vi.mock("../api/index.ts", () => ({
	sseAuth: vi.fn(() => Promise.resolve({ status: "ok" })),
}));

const { sseAuth } = await import("../api/index.ts");
const { SseTransportController } = await import("./sseTransport.ts");

type Listener = (data: string) => void;

class FakeSocket implements SseSocket {
	url: string;
	closed = false;
	openHandler: (() => void) | null = null;
	errorHandler: (() => void) | null = null;
	listeners = new Map<string, Listener[]>();

	constructor(url: string) {
		this.url = url;
	}

	addEventListener(event: string, handler: Listener): void {
		const list = this.listeners.get(event) ?? [];
		list.push(handler);
		this.listeners.set(event, list);
	}

	onOpen(handler: () => void): void {
		this.openHandler = handler;
	}

	onError(handler: () => void): void {
		this.errorHandler = handler;
	}

	isClosed(): boolean {
		return this.closed;
	}

	isConnecting(): boolean {
		return false;
	}

	close(): void {
		this.closed = true;
	}

	emit(event: string, data: unknown): void {
		const raw = JSON.stringify(data);
		for (const handler of this.listeners.get(event) ?? []) handler(raw);
	}
}

let sockets: FakeSocket[] = [];

function lastSocket(): FakeSocket {
	const socket = sockets[sockets.length - 1];
	if (socket === undefined) throw new Error("no socket");
	return socket;
}

beforeEach(() => {
	sockets = [];
	resetShared();
	configureShared({
		crypto: {
			randomUUID: () => "conn-1",
		} as never,
		sse: {
			connect(url) {
				const socket = new FakeSocket(url);
				sockets.push(socket);
				return socket;
			},
		},
	});
	vi.useFakeTimers();
	vi.clearAllMocks();
});

afterEach(() => {
	vi.useRealTimers();
	resetShared();
});

describe("SseTransportController", () => {
	it("connects, authenticates and dispatches parsed events in order", async () => {
		const seen: string[] = [];
		const controller = new SseTransportController((event) => {
			seen.push(event);
		});
		controller.start("tok");
		const socket = lastSocket();
		expect(socket.url).toBe("/api/events?connectionId=conn-1");
		socket.openHandler?.();
		expect(sseAuth).toHaveBeenCalledWith("conn-1", "tok");

		socket.emit("new_message", { id: "m1" });
		socket.emit("message_deleted", { id: "m1" });
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();
		expect(seen).toEqual(["new_message", "message_deleted"]);
		controller.stop();
	});

	it("ignores malformed JSON and closes on stop", async () => {
		const seen: string[] = [];
		const controller = new SseTransportController((event) => {
			seen.push(event);
		});
		controller.start("tok");
		const socket = lastSocket();
		for (const handler of socket.listeners.get("new_message") ?? []) {
			handler("not-json{");
		}
		await Promise.resolve();
		expect(seen).toEqual([]);
		controller.stop();
		expect(socket.closed).toBe(true);
	});
});

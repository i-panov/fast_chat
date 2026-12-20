import { describe, expect, it, vi } from "vitest";
import {
	applyAppStateToSse,
	createFetchSseTransport,
	parseEventBlock,
} from "./sse.ts";

function block(text: string): Uint8Array {
	return new TextEncoder().encode(text);
}

describe("mobile SSE transport", () => {
	it("parses event/data fields and ignores comments", () => {
		const events: Array<[string, string]> = [];
		parseEventBlock(
			block(': comment\nevent: new_message\ndata: {"id":"m1"}'),
			(event, data) => events.push([event, data]),
		);
		expect(events).toEqual([["new_message", '{"id":"m1"}']]);
	});

	it("streams chunks over fetch and dispatches open/event", async () => {
		const encoder = new TextEncoder();
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode('event: new_message\ndata: {"id":'));
				controller.enqueue(encoder.encode('"m1"}\n\n'));
				controller.close();
			},
		});
		const transport = createFetchSseTransport({
			urlBuilder: (path) => `https://chat.test${path}`,
			fetch: async () => new Response(stream, { status: 200 }),
		});
		const socket = transport.connect("/api/events?connectionId=x");
		const events: string[] = [];
		let opened = false;
		socket.onOpen(() => {
			opened = true;
		});
		socket.addEventListener("new_message", (data) => events.push(data));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(opened).toBe(true);
		expect(events).toEqual(['{"id":"m1"}']);
	});
});

describe("app state SSE lifecycle", () => {
	it("stops the SSE stream when the app leaves the foreground", () => {
		const transport = { start: vi.fn(), stop: vi.fn() };
		const sync = vi.fn();
		applyAppStateToSse("background", transport, "token-1", sync);
		applyAppStateToSse("inactive", transport, "token-1", sync);

		expect(transport.stop).toHaveBeenCalledTimes(2);
		expect(transport.start).not.toHaveBeenCalled();
		expect(sync).not.toHaveBeenCalled();
	});

	it("reconnects and syncs when the app returns to the foreground", () => {
		const transport = { start: vi.fn(), stop: vi.fn() };
		const sync = vi.fn();
		applyAppStateToSse("active", transport, "token-1", sync);

		expect(transport.start).toHaveBeenCalledWith("token-1");
		expect(transport.stop).not.toHaveBeenCalled();
		expect(sync).toHaveBeenCalledTimes(1);
	});
});

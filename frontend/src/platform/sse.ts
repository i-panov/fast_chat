import type {
	SseSocket,
	SseTransportPort,
} from "@fastchat/shared/ports/platform";

function wrapEventSource(source: EventSource): SseSocket {
	return {
		addEventListener(event, handler) {
			source.addEventListener(event, (e) => {
				const data: unknown = e.data;
				handler(typeof data === "string" ? data : String(data));
			});
		},
		onOpen(handler) {
			source.onopen = () => handler();
		},
		onError(handler) {
			source.onerror = () => handler();
		},
		isClosed() {
			try {
				return source.readyState === EventSource.CLOSED;
			} catch {
				return true;
			}
		},
		isConnecting() {
			try {
				return source.readyState === EventSource.CONNECTING;
			} catch {
				return false;
			}
		},
		close() {
			source.close();
		},
	};
}

export const webSse: SseTransportPort = {
	connect(url) {
		return wrapEventSource(new EventSource(url));
	},
};

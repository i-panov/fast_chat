import {
	isAcceptedCallPayload,
	isEndedCallPayload,
	isIceCallPayload,
	isIncomingCallPayload,
} from "./callPayloads.ts";

export interface CallSignalTarget {
	handleIncoming(payload: unknown): void;
	handleAccepted(payload: unknown): void;
	handleEnded(payload: unknown): void;
	handleIce(payload: unknown): void;
}

// handleCallEvent routes a signaling event to the manager; unknown events are
// ignored because the SSE stream carries the whole domain.
export function handleCallEvent(
	manager: CallSignalTarget,
	event: string,
	data: unknown,
): void {
	switch (event) {
		case "call_incoming":
			if (!isIncomingCallPayload(data)) return;
			manager.handleIncoming(data);
			return;
		case "call_accepted":
			if (!isAcceptedCallPayload(data)) return;
			manager.handleAccepted(data);
			return;
		case "call_ended":
			if (!isEndedCallPayload(data)) return;
			manager.handleEnded(data);
			return;
		case "call_ice":
			if (!isIceCallPayload(data)) return;
			manager.handleIce(data);
			return;
		default:
			return;
	}
}

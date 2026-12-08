import { ApiError } from "../api.ts";
import type { CallPhase } from "../types/call.ts";
import type { GroupCallPhaseState } from "../types/groupCall.ts";
import type { CallView } from "./callTypes.ts";

// CallUiKind separates the two call transports the interface renders. The
// panels differ in what they can do (a group call cannot be ended for
// everyone), but the controls and the status line are shared.
export type CallUiKind = "direct" | "group";

// CallUiPhase is the phase both transports agree on. A group call adds
// "joining", "moved" and "error"; they describe a call that is not going on,
// but the interface still has to name them.
export type CallUiPhase =
	| "idle"
	| "outgoing"
	| "incoming"
	| "active"
	| "ended"
	| "joining"
	| "moved"
	| "error";

// CallUiEncryption tells how the media is protected. A direct call is
// encrypted on the wire by DTLS-SRTP but is not end-to-end encrypted; a group
// call is E2EE only when the key was published and applied.
export type CallUiEncryption = "e2ee" | "transport" | "none";

export interface CallUiState {
	kind: CallUiKind;
	phase: CallUiPhase;
	peerLabel: string;
	participantCount: number;
	micEnabled: boolean;
	cameraEnabled: boolean;
	canToggleCamera: boolean;
	encryption: CallUiEncryption;
}

// GroupCallUiSource is the part of useGroupCall the adapter reads. It is
// structural on purpose: the adapter does not depend on the hook module.
export interface GroupCallUiSource {
	phase: "idle" | "joining" | "active" | "moved" | "ended" | "error";
	call: { participantCount: number } | null;
	participants: readonly {
		identity: string;
		isMicrophoneEnabled: boolean;
	}[];
	micEnabled: boolean;
	cameraEnabled: boolean;
	encrypted: boolean;
}

const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409;

// GENERIC_FAILURE is the fallback for a failure the interface cannot name
// more precisely.
const GENERIC_FAILURE = "call.failed";

const CALLER_BUSY_CODE = "busy-caller";
const FEDERATION_UNAVAILABLE_CODE = "federation-unavailable";

// GROUP_ERROR_CODES are the group-call codes that have their own message.
// Everything else (a network failure, an unknown server answer) falls back to
// the generic group-call error.
const GROUP_ERROR_CODES = new Set([
	"full",
	"notFederated",
	"botMember",
	"e2eeUnsupported",
	"livekitDown",
	"csp",
	"keyUnavailable",
	"noKeys",
	"ended",
	"notGroup",
]);

// DIRECT_ERROR_CODES are shared by both transports: being busy is the same
// message whichever call tried to start.
const DIRECT_ERROR_CODES: Record<string, string> = {
	busy: "call.busy",
	selfBusy: "call.selfBusy",
};

// callErrorKey maps a direct-call failure (an ApiError) or a group-call code
// to one translation key. Both surfaces use it, so the same failure is named
// the same way whichever call it came from.
export function callErrorKey(error: unknown): string {
	if (typeof error === "string") {
		const shared = DIRECT_ERROR_CODES[error];
		if (shared !== undefined) return shared;

		return GROUP_ERROR_CODES.has(error)
			? `call.error.${error}`
			: "call.error.failed";
	}

	if (!(error instanceof ApiError)) return GENERIC_FAILURE;
	if (error.code === CALLER_BUSY_CODE) return "call.selfBusy";

	switch (error.status) {
		case HTTP_CONFLICT:
			return "call.busy";
		case HTTP_FORBIDDEN:
			return error.code === FEDERATION_UNAVAILABLE_CODE
				? "call.remote"
				: GENERIC_FAILURE;
		default:
			return GENERIC_FAILURE;
	}
}

// toUiPhase maps a transport phase to the single UI phase union both call
// surfaces compare. Direct and group transports keep their own narrow phase
// types; the interface reads them only through this mapper, so a phase the
// shared chrome does not know cannot leak into a comparison unnoticed.
export function toUiPhase(phase: CallPhase): CallUiPhase;
export function toUiPhase(phase: GroupCallPhaseState): CallUiPhase;
export function toUiPhase(phase: CallPhase | GroupCallPhaseState): CallUiPhase {
	return phase;
}

// fromDirectCall turns the 1-1 call view into the shared shape.
export function fromDirectCall(call: CallView): CallUiState {
	return {
		kind: "direct",
		phase: call.phase,
		peerLabel: call.peerNick ?? "",
		participantCount: 2,
		micEnabled: !call.muted,
		cameraEnabled: call.cameraOn,
		canToggleCamera: (call.localStream?.getVideoTracks().length ?? 0) > 0,
		// DTLS-SRTP protects the wire, not the endpoints: the interface must
		// not claim end-to-end encryption for a direct call.
		encryption: "transport",
	};
}

// fromGroupCall turns the group-call hook state into the shared shape.
export function fromGroupCall(state: GroupCallUiSource): CallUiState {
	const liveParticipants = state.participants.length;
	const serverParticipants = state.call?.participantCount ?? 0;

	return {
		kind: "group",
		phase: state.phase,
		peerLabel: "",
		participantCount: Math.max(liveParticipants, serverParticipants),
		micEnabled: state.micEnabled,
		cameraEnabled: state.cameraEnabled,
		canToggleCamera: true,
		encryption: state.encrypted ? "e2ee" : "none",
	};
}

// CallSession is the one shape both transports expose to the page: the kind,
// the shared state and whether the device is occupied. The page never has to
// ask which hook produced it.
export interface CallSession {
	kind: CallUiKind;
	state: CallUiState;
	// busy is true while the device holds media: a ringing direct call counts,
	// because the microphone may already be open.
	busy: boolean;
}

export function directCallSession(call: CallView): CallSession {
	const phase = toUiPhase(call.phase);
	return {
		kind: "direct",
		state: fromDirectCall(call),
		busy: phase === "outgoing" || phase === "incoming" || phase === "active",
	};
}

export function groupCallSession(state: GroupCallUiSource): CallSession {
	const phase = toUiPhase(state.phase);
	return {
		kind: "group",
		state: fromGroupCall(state),
		busy: phase === "joining" || phase === "active",
	};
}

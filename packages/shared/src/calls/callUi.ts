import { ApiError } from "../api/index.ts";

export type CallUiKind = "direct" | "group";

export type CallUiPhase =
	| "idle"
	| "outgoing"
	| "incoming"
	| "active"
	| "ended"
	| "joining"
	| "moved"
	| "error";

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

export interface DirectCallUiSource {
	phase: CallUiPhase;
	peerNick?: string;
	muted: boolean;
	cameraOn: boolean;
	localStream?: { getVideoTracks(): readonly unknown[] };
}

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
const GENERIC_FAILURE = "call.failed";
const CALLER_BUSY_CODE = "busy-caller";
const FEDERATION_UNAVAILABLE_CODE = "federation-unavailable";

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

const DIRECT_ERROR_CODES: Record<string, string> = {
	busy: "call.busy",
	selfBusy: "call.selfBusy",
};

// callErrorKey maps a direct-call failure (ApiError) or group-call code to
// one translation key shared by both call surfaces.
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

export function toUiPhase(phase: CallUiPhase): CallUiPhase;
export function toUiPhase(phase: CallUiPhase): CallUiPhase {
	return phase;
}

export function fromDirectCall(call: DirectCallUiSource): CallUiState {
	return {
		kind: "direct",
		phase: call.phase,
		peerLabel: call.peerNick ?? "",
		participantCount: 2,
		micEnabled: !call.muted,
		cameraEnabled: call.cameraOn,
		canToggleCamera: (call.localStream?.getVideoTracks().length ?? 0) > 0,
		encryption: "transport",
	};
}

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

export interface CallSession {
	kind: CallUiKind;
	state: CallUiState;
	busy: boolean;
}

export function directCallSession(call: DirectCallUiSource): CallSession {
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

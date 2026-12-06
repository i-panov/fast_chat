import type {
	CallAcceptedPayload,
	CallIncomingPayload,
	CallRole,
	ICEConfig,
} from "../types/api.ts";
import type { CallPhase } from "../types/call.ts";

export type { CallView } from "../types/call.ts";

// CallApi is the part of the server the manager talks to.
export interface CallApi {
	token: string;
	// getIceServers returns the STUN and TURN servers of the server. Without
	// them the call only connects inside one network.
	getIceServers: (token: string) => Promise<ICEConfig>;
	startCall: (
		token: string,
		chatId: string,
		offer: string,
	) => Promise<{ callId: string; state: string; iceServers?: ICEConfig }>;
	acceptCall: (
		token: string,
		callId: string,
		answer: string,
	) => Promise<{ callId: string; state: string; iceServers?: ICEConfig }>;
	rejectCall: (token: string, callId: string) => Promise<{ status: string }>;
	hangupCall: (
		token: string,
		callId: string,
		reason?: string,
	) => Promise<{ status: string }>;
	sendCallIce: (
		token: string,
		callId: string,
		candidate: RTCIceCandidateInit,
	) => Promise<{ status: string }>;
}

// CallContext is the state of the call the manager keeps: the connection, the
// media and the phase.
export interface CallContext {
	phase: CallPhase;
	// role tells which side of the call the user is on. It survives the end
	// of the call: the two sides report the end differently.
	role?: CallRole;
	callId?: string;
	chatId?: string;
	peerId?: string;
	peerNick?: string;
	// pendingOffer is the description of the incoming call. It waits for the
	// user to accept it.
	pendingOffer?: string;
	// accepting tells that this tab is the one that accepted the call: the
	// server tells the other tabs of the same user too, and they must not
	// take the call for themselves.
	accepting: boolean;
	// reason is why the last call ended. It survives the end of the call, so
	// the interface can report it.
	reason?: string;
	// lastEndedCallId deduplicates terminal events: the server keeps an
	// ended call for a while, and its ending is news only once.
	lastEndedCallId?: string;
	localStream?: MediaStream;
	remoteStream?: MediaStream;
	peer?: RTCPeerConnection;
	// remoteReady tells whether the connection knows the description of the
	// other side: a candidate that arrives earlier waits for it.
	remoteReady: boolean;
	pendingCandidates: RTCIceCandidateInit[];
	// pendingAnswer is the answer of the other side. It can arrive before
	// the client knows the identifier of the call, so it waits for it.
	pendingAnswer?: { callId: string; sdp: string };
	// outgoingCandidates are the candidates of the caller, collected before
	// the server answered with the identifier of the call.
	outgoingCandidates: RTCIceCandidateInit[];
	muted: boolean;
	cameraOn: boolean;
	// The local camera capability is refreshed after the media is acquired.
	canSwitchCamera?: boolean;
	facingMode?: "user" | "environment";
	iceServers: RTCIceServer[];
	// remoteIce are the servers of the peer of a federated call. The
	// connection is built with the union of both sides: each side only
	// reaches its own relay.
	remoteIce?: ICEConfig;
	// generation invalidates the running operations: every start and every
	// incoming call begins a new one, so a late answer does not touch the
	// call that replaced it.
	generation: number;
	// disconnectTimer is the grace period after a transient "disconnected"
	// state: the connection often recovers on its own, so the call ends
	// locally (and on the server) only if it is still down when it fires.
	disconnectTimer?: ReturnType<typeof setTimeout>;
}

// isRecord guards a signaling payload: a broken event must not throw inside
// the SSE handler.
function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value !== "";
}

// isStringArray tells whether a value is a list of strings.
function isStringArray(value: unknown): value is string[] {
	return (
		Array.isArray(value) && value.every((item) => typeof item === "string")
	);
}

// isICEConfig tells whether a value carries ICE servers of the peer. A
// broken federated payload must not break the call: the local servers alone
// still connect calls inside one network.
export function isICEConfig(value: unknown): value is ICEConfig {
	if (!isRecord(value)) return false;
	if (!isStringArray(value.stun)) return false;
	if (!Array.isArray(value.turn)) return false;

	return value.turn.every(
		(turn) =>
			isRecord(turn) &&
			isStringArray(turn.urls) &&
			typeof turn.username === "string" &&
			typeof turn.credential === "string",
	);
}

// isIncomingCallPayload tells whether an event carries a call to take.
export function isIncomingCallPayload(
	data: unknown,
): data is CallIncomingPayload {
	if (!isRecord(data)) return false;
	if (!isNonEmptyString(data.callId)) return false;
	if (typeof data.chatId !== "string") return false;
	if (!isNonEmptyString(data.offer)) return false;
	if (!isRecord(data.from)) return false;
	if (!isNonEmptyString(data.from.id)) return false;
	if (typeof data.from.nick !== "string") return false;

	return data.iceServers == null || isICEConfig(data.iceServers);
}

// isAcceptedCallPayload tells whether an event carries an answer or the news
// that another tab took the call.
export function isAcceptedCallPayload(
	data: unknown,
): data is CallAcceptedPayload {
	if (!isRecord(data)) return false;
	if (!isNonEmptyString(data.callId)) return false;
	if (data.answer !== undefined && !isNonEmptyString(data.answer)) {
		return false;
	}

	return data.iceServers == null || isICEConfig(data.iceServers);
}

// isEndedCallPayload tells whether an event can be matched to a call.
export function isEndedCallPayload(data: unknown): boolean {
	return isRecord(data) && isNonEmptyString(data.callId);
}

// isIceCallPayload tells whether an event carries a candidate.
export function isIceCallPayload(data: unknown): boolean {
	if (!isRecord(data)) return false;

	return (
		isRecord(data.candidate) &&
		(data.callId === undefined || typeof data.callId === "string")
	);
}

// unionIceServers merges the servers of this server with the ones of the
// peer. A federated call needs both relays: each side only reaches its own
// TURN, so the connection is built with the union.
export function unionIceServers(
	local: ICEConfig,
	remote?: ICEConfig,
): RTCIceServer[] {
	return [
		...local.stun.map((url) => ({ urls: url })),
		...(remote?.stun ?? []).map((url) => ({ urls: url })),
		...local.turn.map((turn) => ({
			urls: turn.urls,
			username: turn.username,
			credential: turn.credential,
		})),
		...(remote?.turn ?? []).map((turn) => ({
			urls: turn.urls,
			username: turn.username,
			credential: turn.credential,
		})),
	];
}

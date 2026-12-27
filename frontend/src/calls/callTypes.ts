import type { CallContextLike } from "@fastchat/shared/calls/callContext";
import type { CallProof, CallRole, ICEConfig } from "../types/api.ts";
import type { CallPhase } from "../types/call.ts";

export {
	isAcceptedCallPayload,
	isEndedCallPayload,
	isICEConfig,
	isIceCallPayload,
	isIncomingCallPayload,
	unionIceServers,
} from "@fastchat/shared/calls/callPayloads";
export type { CallView } from "../types/call.ts";

export interface CallApi {
	token: string;
	getIceServers: (token: string) => Promise<ICEConfig>;
	startCall: (
		token: string,
		chatId: string,
		offer: string,
		proof?: CallProof,
	) => Promise<{ callId: string; state: string; iceServers?: ICEConfig }>;
	acceptCall: (
		token: string,
		callId: string,
		answer: string,
		proof?: CallProof,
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

export interface CallContext extends CallContextLike {
	phase: CallPhase;
	role?: CallRole;
	localStream?: MediaStream;
	remoteStream?: MediaStream;
	peer?: RTCPeerConnection;
	pendingCandidates: RTCIceCandidateInit[];
	outgoingCandidates: RTCIceCandidateInit[];
	iceServers: RTCIceServer[];
	remoteIce?: ICEConfig;
}

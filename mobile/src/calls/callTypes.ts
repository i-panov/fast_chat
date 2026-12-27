import type { CallContextLike } from "@fastchat/shared/calls/callContext";
import type {
	CallProof,
	CallRole,
	ICEConfig,
} from "@fastchat/shared/types/api";
import type {
	MediaStream,
	RTCPeerConnection,
} from "@livekit/react-native-webrtc";

export type CallPhase = "idle" | "outgoing" | "incoming" | "active" | "ended";

export interface CallView {
	phase: CallPhase;
	role?: CallRole;
	callId?: string;
	chatId?: string;
	peerId?: string;
	peerNick?: string;
	reason?: string;
	localStream?: MediaStream;
	remoteStream?: MediaStream;
	muted: boolean;
	cameraOn: boolean;
	canSwitchCamera?: boolean;
	facingMode?: "user" | "environment";
}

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
		candidate: {
			candidate?: string;
			sdpMid?: string | null;
			sdpMLineIndex?: number | null;
			usernameFragment?: string | null;
		},
	) => Promise<{ status: string }>;
}

export interface CallContext extends CallContextLike {
	phase: CallPhase;
	localStream?: MediaStream;
	remoteStream?: MediaStream;
	peer?: RTCPeerConnection;
	iceServers: Array<{
		urls: string | string[];
		username?: string;
		credential?: string;
	}>;
	pendingCandidates: unknown[];
	outgoingCandidates: unknown[];
}

import type { CallRole, ICEConfig } from "../types/api.ts";

export type CallLifecyclePhase =
	"idle" | "outgoing" | "incoming" | "active" | "ended";

export interface CallMediaStreamLike {
	getTracks(): { stop(): void }[];
}

export interface CallMediaPeerLike {
	close(): void;
}

// CallContextLike is the platform-neutral state of a direct call. Hosts add
// their transport types (WebRTC on web, another peer adapter on mobile).
export interface CallContextLike {
	phase: CallLifecyclePhase;
	role?: CallRole;
	callId?: string;
	chatId?: string;
	peerId?: string;
	peerNick?: string;
	pendingOffer?: string;
	offerIdentityKey?: string;
	offerSignature?: string;
	accepting: boolean;
	reason?: string;
	lastEndedCallId?: string;
	localStream?: CallMediaStreamLike;
	remoteStream?: CallMediaStreamLike;
	peer?: CallMediaPeerLike;
	remoteReady: boolean;
	pendingCandidates: unknown[];
	pendingAnswer?: {
		callId: string;
		sdp: string;
		identityKey?: string;
		signature?: string;
		fromId?: string;
	};
	outgoingCandidates: unknown[];
	muted: boolean;
	cameraOn: boolean;
	canSwitchCamera?: boolean;
	facingMode?: "user" | "environment";
	remoteIce?: ICEConfig;
	generation: number;
	disconnectTimer?: ReturnType<typeof setTimeout>;
}

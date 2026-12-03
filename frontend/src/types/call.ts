import type { CallRole } from "./api.ts";

// CallPhase is the phase of the call the user is in.
export type CallPhase = "idle" | "outgoing" | "incoming" | "active" | "ended";

// CallView is the state of the call the interface renders.
export interface CallView {
	phase: CallPhase;
	role?: CallRole;
	callId?: string;
	chatId?: string;
	peerId?: string;
	peerNick?: string;
	// reason is why the last call ended: the other side did not answer, it
	// disconnected, or it hung up.
	reason?: string;
	localStream?: MediaStream;
	remoteStream?: MediaStream;
	muted: boolean;
	cameraOn: boolean;
}

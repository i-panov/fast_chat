import type { CallContextLike, CallMediaStreamLike } from "./callContext.ts";

export const DISCONNECT_GRACE_MS = 10_000;

export interface CallHangupApi {
	token: string;
	hangupCall(token: string, callId: string, reason?: string): Promise<unknown>;
}

export function endRemoteCall(
	ctx: Pick<CallContextLike, "callId">,
	api: CallHangupApi,
): void {
	if (ctx.callId === undefined) return;
	const callId = ctx.callId;
	void api.hangupCall(api.token, callId, "peer-left").catch(() => undefined);
}

export function settleEnded(
	ctx: CallContextLike,
	notify: () => void,
	ending: Record<string, unknown>,
): void {
	ctx.generation += 1;
	ctx.accepting = false;
	releaseMedia(ctx);
	ctx.muted = false;
	ctx.cameraOn = true;

	const adopted = ctx.callId === undefined;
	if (adopted && typeof ending.callId === "string") {
		ctx.callId = ending.callId;
	}
	if (adopted) {
		ctx.peerId = undefined;
		ctx.peerNick = undefined;
	}
	if (typeof ending.callId === "string") {
		ctx.lastEndedCallId = ending.callId;
	}
	if (typeof ending.chatId === "string") ctx.chatId = ending.chatId;
	if (typeof ending.peerId === "string") ctx.peerId = ending.peerId;
	if (typeof ending.peerNick === "string") ctx.peerNick = ending.peerNick;
	if (ending.role === "caller" || ending.role === "callee") {
		ctx.role = ending.role;
	}
	ctx.reason = typeof ending.reason === "string" ? ending.reason : undefined;
	ctx.phase = "ended";
	notify();
}

export function stopStream(stream?: CallMediaStreamLike): void {
	for (const track of stream?.getTracks() ?? []) {
		track.stop();
	}
}

export function releaseMedia(ctx: CallContextLike): void {
	if (ctx.disconnectTimer !== undefined) {
		clearTimeout(ctx.disconnectTimer);
		ctx.disconnectTimer = undefined;
	}
	stopStream(ctx.localStream);
	stopStream(ctx.remoteStream);
	ctx.peer?.close();
	ctx.localStream = undefined;
	ctx.remoteStream = undefined;
	ctx.peer = undefined;
	ctx.remoteReady = false;
	ctx.pendingCandidates = [];
	ctx.outgoingCandidates = [];
	ctx.pendingOffer = undefined;
	ctx.pendingAnswer = undefined;
}

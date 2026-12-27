import type { CallAcceptedPayload, CallIncomingPayload } from "../types/api.ts";
import type { CallContextLike } from "./callContext.ts";
import { releaseMedia } from "./callEndings.ts";
import {
	isAcceptedCallPayload,
	isEndedCallPayload,
	isIceCallPayload,
	isIncomingCallPayload,
} from "./callPayloads.ts";

const MAX_PENDING_CANDIDATES = 256;

export function prepareOutgoingCallSignal(
	ctx: CallContextLike,
	chatId: string,
): number {
	const generation = ctx.generation + 1;
	ctx.generation = generation;
	ctx.accepting = false;
	ctx.reason = undefined;
	ctx.callId = undefined;
	ctx.chatId = undefined;
	ctx.peerId = undefined;
	ctx.peerNick = undefined;
	ctx.offerIdentityKey = undefined;
	ctx.offerSignature = undefined;
	ctx.remoteIce = undefined;
	ctx.muted = false;
	ctx.cameraOn = true;
	releaseMedia(ctx);
	ctx.phase = "outgoing";
	ctx.role = "caller";
	ctx.chatId = chatId;
	return generation;
}

export function applyIncomingCallSignal(
	ctx: CallContextLike,
	payload: unknown,
): CallIncomingPayload | null {
	if (!isIncomingCallPayload(payload)) return null;
	if (ctx.phase === "outgoing" || ctx.phase === "active") return null;
	if (ctx.phase === "incoming" && ctx.callId === payload.callId) return null;

	ctx.generation += 1;
	releaseMedia(ctx);
	ctx.accepting = false;
	ctx.callId = payload.callId;
	ctx.chatId = payload.chatId;
	ctx.peerId = payload.from.id;
	ctx.peerNick = payload.from.nick;
	ctx.pendingOffer = payload.offer;
	ctx.offerIdentityKey = payload.fromIdentityKey;
	ctx.offerSignature = payload.offerSignature;
	ctx.remoteIce = payload.iceServers;
	ctx.phase = "incoming";
	ctx.role = "callee";
	ctx.pendingCandidates = [];
	ctx.reason = undefined;
	ctx.muted = false;
	ctx.cameraOn = true;
	return payload;
}

export type AcceptedSignalResult =
	| { kind: "ignored" }
	| {
			kind: "apply-answer";
			pending: {
				callId: string;
				sdp: string;
				identityKey?: string;
				signature?: string;
				fromId?: string;
			};
	  }
	| { kind: "taken-elsewhere" };

export function applyAcceptedCallSignal(
	ctx: CallContextLike,
	payload: unknown,
): AcceptedSignalResult {
	if (!isAcceptedCallPayload(payload)) return { kind: "ignored" };
	const data: CallAcceptedPayload = payload;
	if (data.iceServers !== undefined) {
		ctx.remoteIce = data.iceServers;
	}
	if (data.answer === undefined) {
		if (!ctx.accepting && ctx.phase === "incoming") {
			ctx.reason = "taken-elsewhere";
			return { kind: "taken-elsewhere" };
		}
		return { kind: "ignored" };
	}
	const pending = {
		callId: data.callId,
		sdp: data.answer,
		identityKey: data.fromIdentityKey,
		signature: data.answerSignature,
		fromId: data.fromId,
	};
	ctx.pendingAnswer = pending;
	return { kind: "apply-answer", pending };
}

export function handleEndedCallSignal(
	ctx: CallContextLike,
	payload: unknown,
): Record<string, unknown> | null {
	if (!isEndedCallPayload(payload)) return null;
	const data = payload as Record<string, unknown>;
	if (ctx.callId !== undefined && data.callId !== ctx.callId) return null;
	if (data.callId === ctx.lastEndedCallId) return null;
	if (ctx.callId === undefined && typeof data.peerId !== "string") return null;
	return data;
}

export type IceSignalResult =
	| { kind: "ignored" }
	| { kind: "queued" }
	| { kind: "apply"; candidate: unknown };

export function applyIncomingIceSignal(
	ctx: CallContextLike,
	payload: unknown,
): IceSignalResult {
	if (!isIceCallPayload(payload)) return { kind: "ignored" };
	const data = payload as { callId?: string; candidate: unknown };
	if (ctx.callId === undefined) {
		if (
			data.callId !== undefined &&
			ctx.pendingAnswer !== undefined &&
			data.callId !== ctx.pendingAnswer.callId
		) {
			return { kind: "ignored" };
		}
		if (ctx.phase === "idle" && ctx.pendingAnswer === undefined) {
			return { kind: "ignored" };
		}
	} else if (data.callId !== undefined && data.callId !== ctx.callId) {
		return { kind: "ignored" };
	}
	if (!ctx.peer || !ctx.remoteReady) {
		if (ctx.pendingCandidates.length < MAX_PENDING_CANDIDATES) {
			ctx.pendingCandidates.push(data.candidate);
		}
		return { kind: "queued" };
	}
	return { kind: "apply", candidate: data.candidate };
}

export function toggleMutedState(ctx: CallContextLike): boolean {
	ctx.muted = !ctx.muted;
	return ctx.muted;
}

export function toggleCameraState(ctx: CallContextLike): boolean {
	ctx.cameraOn = !ctx.cameraOn;
	return ctx.cameraOn;
}

export function dismissEndedCallState(ctx: CallContextLike): boolean {
	if (ctx.phase !== "ended") return false;
	ctx.phase = "idle";
	ctx.reason = undefined;
	ctx.callId = undefined;
	ctx.chatId = undefined;
	ctx.peerId = undefined;
	ctx.peerNick = undefined;
	ctx.role = undefined;
	return true;
}

export function resetCallContext(ctx: CallContextLike): void {
	ctx.phase = "idle";
	ctx.callId = undefined;
	ctx.chatId = undefined;
	ctx.peerId = undefined;
	ctx.peerNick = undefined;
	ctx.offerIdentityKey = undefined;
	ctx.offerSignature = undefined;
	ctx.remoteIce = undefined;
	ctx.accepting = false;
	ctx.muted = false;
	ctx.cameraOn = true;
	ctx.canSwitchCamera = false;
	ctx.facingMode = undefined;
}

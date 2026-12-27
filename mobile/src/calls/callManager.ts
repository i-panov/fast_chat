/* eslint-disable max-lines -- the manager owns signalling, media, peer and camera lifecycles; decomposition is a tracked follow-up. */
import {
	endRemoteCall,
	releaseMedia,
	settleEnded,
	stopStream,
} from "@fastchat/shared/calls/callEndings";
import type { CallSigner } from "@fastchat/shared/calls/callIdentity";
import {
	isICEConfig,
	unionIceServers,
} from "@fastchat/shared/calls/callPayloads";
import {
	applyAcceptedCallSignal,
	applyIncomingCallSignal,
	applyIncomingIceSignal,
	dismissEndedCallState,
	handleEndedCallSignal,
	prepareOutgoingCallSignal,
	resetCallContext,
	toggleCameraState,
	toggleMutedState,
} from "@fastchat/shared/calls/callSignaling";
import { type MediaStream, mediaDevices } from "@livekit/react-native-webrtc";
import { createPeer } from "./callPeer.ts";
import type { CallApi, CallContext, CallView } from "./callTypes.ts";

const MEDIA_CONSTRAINTS = { audio: true, video: true };
const AUDIO_ONLY_CONSTRAINTS = { audio: true };

// CallManager owns the peer connection and the media of a direct call. The
// signalling rules and the state machine are shared with the web client; this
// file only supplies the react-native-webrtc transport (media capture, peer
// connection, camera switch).
export interface CallManager {
	start(chatId: string): Promise<void>;
	accept(): Promise<void>;
	reject(): Promise<void>;
	hangup(reason?: string): Promise<void>;
	timeout(): void;
	handleIncoming(payload: unknown): void;
	handleAccepted(payload: unknown): void;
	handleEnded(payload: unknown): void;
	handleIce(payload: unknown): void;
	toggleMute(): void;
	toggleCamera(): void;
	switchCamera(): Promise<void>;
	end(): void;
	dismiss(): void;
	state(): CallView;
	subscribe(listener: () => void): () => void;
}

export function createCallManager(
	api: CallApi,
	initialIceServers: CallContext["iceServers"] = [],
	signer?: CallSigner,
): CallManager {
	const ctx: CallContext = {
		phase: "idle",
		accepting: false,
		remoteReady: false,
		pendingCandidates: [],
		outgoingCandidates: [],
		muted: false,
		cameraOn: true,
		canSwitchCamera: false,
		facingMode: "user",
		iceServers: initialIceServers,
		generation: 0,
	};

	const listeners = new Set<() => void>();

	function notify() {
		for (const listener of listeners) {
			listener();
		}
	}

	const endCall = () => {
		ctx.generation += 1;
		releaseMedia(ctx);
		resetCallContext(ctx);
		notify();
	};

	return {
		start: (chatId: string) => startCall(ctx, api, chatId, notify, signer),

		accept: () => acceptIncomingCall(ctx, api, notify, signer),

		async reject() {
			if (ctx.phase !== "incoming" || ctx.callId === undefined) return;
			if (ctx.accepting) return;

			const callId = ctx.callId;
			ctx.reason = "rejected";
			endCall();

			try {
				await api.rejectCall(api.token, callId);
			} catch {
				// Best effort: the ringing window ends the call anyway.
			}
		},

		async hangup(reason?: string) {
			if (ctx.phase === "idle" || ctx.phase === "ended") return;

			if (ctx.callId === undefined) {
				ctx.reason = reason ?? "hangup";
				endCall();

				return;
			}

			const callId = ctx.callId;
			ctx.reason = reason ?? "hangup";
			endCall();

			try {
				await api.hangupCall(api.token, callId, reason);
			} catch {
				// The server ends a ringing call by its own timer.
			}
		},

		timeout() {
			if (ctx.phase !== "outgoing" && ctx.phase !== "incoming") return;

			if (ctx.callId !== undefined) {
				void api
					.hangupCall(api.token, ctx.callId, "timeout")
					.catch(() => undefined);
			}
			settleEnded(ctx, notify, {
				reason: "timeout",
				callId: ctx.callId,
				role: ctx.role,
				peerId: ctx.peerId,
				peerNick: ctx.peerNick,
			});
		},

		handleIncoming(payload: unknown) {
			if (signer) {
				const candidate = payload as {
					fromIdentityKey?: unknown;
					offerSignature?: unknown;
				};
				if (
					typeof candidate?.fromIdentityKey !== "string" ||
					candidate.fromIdentityKey === "" ||
					typeof candidate.offerSignature !== "string" ||
					candidate.offerSignature === ""
				) {
					return;
				}
			}
			if (applyIncomingCallSignal(ctx, payload) === null) return;
			const generation = ctx.generation;
			const callId = ctx.callId;
			notify();
			if (signer) {
				void signer
					.verifyOffer({
						chatId: ctx.chatId ?? "",
						from: { id: ctx.peerId ?? "", nick: ctx.peerNick ?? "" },
						offer: ctx.pendingOffer ?? "",
						fromIdentityKey: ctx.offerIdentityKey,
						offerSignature: ctx.offerSignature,
					})
					.then((valid) => {
						if (
							!valid &&
							ctx.generation === generation &&
							ctx.callId === callId &&
							ctx.phase === "incoming"
						) {
							endCall();
							if (callId !== undefined) {
								void api.rejectCall(api.token, callId).catch(() => undefined);
							}
						}
					})
					.catch(() => undefined);
			}
		},

		handleAccepted(payload: unknown) {
			const result = applyAcceptedCallSignal(ctx, payload);
			if (result.kind === "ignored") return;
			if (result.kind === "taken-elsewhere") {
				endCall();
				return;
			}
			applyPendingAnswer(ctx, api, notify, signer);
		},

		handleEnded(payload: unknown) {
			const data = handleEndedCallSignal(ctx, payload);
			if (data === null) return;
			settleEnded(ctx, notify, data);
		},

		handleIce(payload: unknown) {
			const result = applyIncomingIceSignal(ctx, payload);
			if (result.kind !== "apply") return;
			void ctx.peer?.addIceCandidate(result.candidate).catch(() => undefined);
		},

		toggleMute() {
			const muted = toggleMutedState(ctx);
			for (const track of ctx.localStream?.getAudioTracks() ?? []) {
				track.enabled = !muted;
			}
			notify();
		},

		toggleCamera() {
			const cameraOn = toggleCameraState(ctx);
			for (const track of ctx.localStream?.getVideoTracks() ?? []) {
				track.enabled = cameraOn;
			}
			notify();
		},

		async switchCamera() {
			switchLocalCamera(ctx, notify);
		},

		end: endCall,

		dismiss() {
			if (!dismissEndedCallState(ctx)) return;
			notify();
		},

		state(): CallView {
			return {
				phase: ctx.phase,
				role: ctx.role,
				callId: ctx.callId,
				chatId: ctx.chatId,
				peerId: ctx.peerId,
				peerNick: ctx.peerNick,
				reason: ctx.reason,
				localStream: ctx.localStream,
				remoteStream: ctx.remoteStream,
				muted: ctx.muted,
				cameraOn: ctx.cameraOn,
				canSwitchCamera: ctx.canSwitchCamera,
				facingMode: ctx.facingMode,
			};
		},

		subscribe(listener: () => void) {
			listeners.add(listener);

			return () => {
				listeners.delete(listener);
			};
		},
	};
}

async function startCall(
	ctx: CallContext,
	api: CallApi,
	chatId: string,
	notify: () => void,
	signer?: CallSigner,
): Promise<void> {
	if (ctx.phase !== "idle" && ctx.phase !== "ended") {
		return;
	}

	const generation = prepareOutgoingCallSignal(ctx, chatId);
	notify();

	let stream: MediaStream | undefined;
	let peer: ReturnType<typeof createPeer> | undefined;

	try {
		const localIce = await loadIceServers(api);

		if (ctx.generation !== generation) return;

		stream = await acquireMedia();

		if (ctx.generation !== generation) {
			stopStream(stream);

			return;
		}

		ctx.cameraOn = stream.getVideoTracks().length > 0;
		ctx.localStream = stream;
		ctx.canSwitchCamera = stream.getVideoTracks().length > 0;
		ctx.facingMode = "user";
		ctx.iceServers = unionIceServers(localIce, ctx.remoteIce);
		peer = createPeer(ctx, api, notify, generation);
		ctx.peer = peer;
		attachLocalTracks(peer, stream);
		applyMediaState(ctx);

		const offer = (await peer.createOffer()) as {
			sdp?: string;
			type?: string;
		};
		await peer.setLocalDescription(
			offer as Parameters<typeof peer.setLocalDescription>[0],
		);
		const offerSdp = offer.sdp ?? "";
		const proof = signer ? await signer.signOffer(chatId, offerSdp) : undefined;
		if (ctx.generation !== generation) return;

		const result = proof
			? await api.startCall(api.token, chatId, offerSdp, proof)
			: await api.startCall(api.token, chatId, offerSdp);

		if (isICEConfig(result.iceServers)) {
			ctx.remoteIce = result.iceServers;
		}

		if (ctx.generation !== generation) {
			stopStream(stream);
			peer?.close();

			await api
				.hangupCall(api.token, result.callId, "hangup")
				.catch(() => undefined);

			return;
		}

		ctx.callId = result.callId;
		ctx.chatId = chatId;
		applyPendingAnswer(ctx, api, notify, signer);
		await flushOutgoingCandidates(ctx, api);
		notify();
	} catch (err) {
		if (ctx.generation !== generation) {
			stopStream(stream);
			peer?.close();

			return;
		}

		releaseMedia(ctx);
		resetCallContext(ctx);
		notify();

		throw err;
	}
}

async function verifyIncomingOffer(
	ctx: CallContext,
	api: CallApi,
	callId: string,
	offer: string,
	generation: number,
	notify: () => void,
	signer?: CallSigner,
): Promise<boolean> {
	if (!signer) return true;
	const valid = await signer.verifyOffer({
		chatId: ctx.chatId ?? "",
		from: { id: ctx.peerId ?? "", nick: ctx.peerNick ?? "" },
		offer,
		fromIdentityKey: ctx.offerIdentityKey,
		offerSignature: ctx.offerSignature,
	});
	if (ctx.generation !== generation) return false;
	if (valid) return true;
	ctx.accepting = false;
	resetCallContext(ctx);
	notify();
	void api.rejectCall(api.token, callId).catch(() => undefined);
	throw new Error("invalid call offer signature");
}

async function acceptIncomingCall(
	ctx: CallContext,
	api: CallApi,
	notify: () => void,
	signer?: CallSigner,
): Promise<void> {
	if (ctx.phase !== "incoming" || ctx.accepting) return;
	if (ctx.callId === undefined || ctx.pendingOffer === undefined) return;

	const generation = ctx.generation + 1;
	ctx.generation = generation;
	const callId = ctx.callId;
	const offer = ctx.pendingOffer;

	ctx.accepting = true;

	let stream: MediaStream | undefined;
	let peer: ReturnType<typeof createPeer> | undefined;

	try {
		if (
			!(await verifyIncomingOffer(
				ctx,
				api,
				callId,
				offer,
				generation,
				notify,
				signer,
			))
		) {
			return;
		}

		const localIce = await loadIceServers(api);

		if (ctx.generation !== generation) return;

		stream = await acquireMedia();

		if (ctx.generation !== generation) {
			stopStream(stream);

			return;
		}

		ctx.cameraOn = stream.getVideoTracks().length > 0;
		ctx.localStream = stream;
		ctx.canSwitchCamera = stream.getVideoTracks().length > 0;
		ctx.facingMode = "user";
		ctx.iceServers = unionIceServers(localIce, ctx.remoteIce);
		peer = createPeer(ctx, api, notify, generation);
		ctx.peer = peer;
		attachLocalTracks(peer, stream);
		applyMediaState(ctx);

		await peer.setRemoteDescription({ type: "offer", sdp: offer });
		ctx.remoteReady = true;
		await flushPendingCandidates(ctx);

		const answer = (await peer.createAnswer()) as {
			sdp?: string;
			type?: string;
		};
		await peer.setLocalDescription(
			answer as Parameters<typeof peer.setLocalDescription>[0],
		);
		const answerSdp = answer.sdp ?? "";
		const proof = signer
			? await signer.signAnswer(ctx.chatId ?? "", answerSdp)
			: undefined;
		if (ctx.generation !== generation) {
			stopStream(stream);
			peer?.close();

			return;
		}

		const result = proof
			? await api.acceptCall(api.token, callId, answerSdp, proof)
			: await api.acceptCall(api.token, callId, answerSdp);

		if (isICEConfig(result.iceServers)) {
			ctx.remoteIce = result.iceServers;
		}

		if (ctx.generation !== generation) {
			stopStream(stream);
			peer?.close();

			return;
		}

		ctx.pendingOffer = undefined;
		ctx.phase = "active";
		notify();
	} catch (err) {
		if (ctx.generation !== generation) {
			stopStream(stream);
			peer?.close();

			return;
		}

		if (stream === undefined) {
			notify();

			throw err;
		}

		releaseMedia(ctx);
		resetCallContext(ctx);
		notify();

		throw err;
	} finally {
		if (ctx.generation === generation) {
			ctx.accepting = false;
		}
	}
}

async function loadIceServers(
	api: CallApi,
): Promise<import("@fastchat/shared/types/api").ICEConfig> {
	try {
		return await api.getIceServers(api.token);
	} catch {
		return { stun: [], turn: [] };
	}
}

async function acquireMedia(): Promise<MediaStream> {
	try {
		return await mediaDevices.getUserMedia(MEDIA_CONSTRAINTS);
	} catch {
		return await mediaDevices.getUserMedia(AUDIO_ONLY_CONSTRAINTS);
	}
}

// switchLocalCamera asks the native WebRTC module to flip between the front
// and the back camera without renegotiating the connection.
function switchLocalCamera(ctx: CallContext, notify: () => void): void {
	const track = ctx.localStream?.getVideoTracks()[0];
	if (track === undefined) return;
	const switchable = track as unknown as { _switchCamera?: () => void };
	if (typeof switchable._switchCamera !== "function") return;
	switchable._switchCamera();
	ctx.facingMode = ctx.facingMode === "user" ? "environment" : "user";
	notify();
}

function attachLocalTracks(
	peer: ReturnType<typeof createPeer>,
	stream: MediaStream,
) {
	for (const track of stream.getTracks()) {
		peer.addTrack(track, stream);
	}
}

function applyMediaState(ctx: CallContext) {
	for (const track of ctx.localStream?.getAudioTracks() ?? []) {
		track.enabled = !ctx.muted;
	}

	for (const track of ctx.localStream?.getVideoTracks() ?? []) {
		track.enabled = ctx.cameraOn;
	}
}

function applyPendingAnswer(
	ctx: CallContext,
	api: CallApi,
	notify: () => void,
	signer?: CallSigner,
) {
	const pending = ctx.pendingAnswer;
	if (pending === undefined) return;
	if (ctx.phase !== "outgoing" || ctx.callId !== pending.callId) return;
	if (!ctx.peer) return;

	const generation = ctx.generation;
	const peer = ctx.peer;

	ctx.pendingAnswer = undefined;

	void (async () => {
		if (signer) {
			const valid = await signer.verifyAnswer(ctx.chatId ?? "", {
				answer: pending.sdp,
				fromId: pending.fromId,
				fromIdentityKey: pending.identityKey,
				answerSignature: pending.signature,
			});
			if (ctx.generation !== generation || ctx.peer !== peer) return;
			if (!valid) {
				endRemoteCall(ctx, api);
				settleEnded(ctx, notify, {
					reason: "peer-left",
					callId: ctx.callId,
					role: ctx.role,
					peerId: ctx.peerId,
					peerNick: ctx.peerNick,
				});

				return;
			}
		}
		try {
			await peer.setRemoteDescription({ type: "answer", sdp: pending.sdp });
		} catch {
			if (ctx.generation !== generation || ctx.peer !== peer) return;
			endRemoteCall(ctx, api);
			settleEnded(ctx, notify, {
				reason: "peer-left",
				callId: ctx.callId,
				role: ctx.role,
				peerId: ctx.peerId,
				peerNick: ctx.peerNick,
			});

			return;
		}

		if (ctx.generation !== generation || ctx.peer !== peer) return;

		ctx.remoteReady = true;
		await flushPendingCandidates(ctx);
		ctx.phase = "active";
		notify();
	})();
}

async function flushPendingCandidates(ctx: CallContext) {
	if (!ctx.peer) return;

	const peer = ctx.peer;
	const queued = ctx.pendingCandidates;
	ctx.pendingCandidates = [];

	for (const candidate of queued) {
		try {
			await peer.addIceCandidate(candidate);
		} catch {
			// A single broken candidate never fails the call.
		}
	}
}

async function flushOutgoingCandidates(ctx: CallContext, api: CallApi) {
	if (ctx.callId === undefined) return;

	const generation = ctx.generation;
	const callId = ctx.callId;
	const queued = ctx.outgoingCandidates;
	ctx.outgoingCandidates = [];

	for (const candidate of queued) {
		if (ctx.generation !== generation) return;
		try {
			await api.sendCallIce(
				api.token,
				callId,
				candidate as Parameters<CallApi["sendCallIce"]>[2],
			);
		} catch {
			// The connection has other candidates.
		}
	}
}

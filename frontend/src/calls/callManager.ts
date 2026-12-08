/* eslint-disable max-lines -- the manager owns signalling, media, peer and camera lifecycles; decomposition is a tracked follow-up. */
import type { ICEConfig } from "../types/api.ts";
import {
	endRemoteCall,
	releaseMedia,
	settleEnded,
	stopStream,
} from "./callEndings.ts";
import { createPeer } from "./callPeer.ts";
import {
	type CallApi,
	type CallContext,
	type CallView,
	isAcceptedCallPayload,
	isEndedCallPayload,
	isICEConfig,
	isIceCallPayload,
	isIncomingCallPayload,
	unionIceServers,
} from "./callTypes.ts";

const MEDIA_CONSTRAINTS: MediaStreamConstraints = {
	audio: true,
	video: true,
};

const AUDIO_ONLY_CONSTRAINTS: MediaStreamConstraints = { audio: true };

// MAX_PENDING_CANDIDATES bounds the candidates an unanswered call buffers:
// the server validates the size of one candidate, not their number.
const MAX_PENDING_CANDIDATES = 256;

// CallManager owns the peer connection and the media of a call. The
// interface never touches WebRTC directly: it asks the manager to start,
// accept or end a call and reads the state it keeps.
//
// The user accepts a call himself: the manager only remembers the incoming
// call until then.
export interface CallManager {
	// start begins a call in a chat. It does nothing when a call is already
	// going on: the user must end it first.
	start(chatId: string): Promise<void>;
	accept(): Promise<void>;
	// reject declines an incoming call.
	reject(): Promise<void>;
	// hangup ends the call for both sides. It works while the call is still
	// being established: the server is told as soon as it answers.
	hangup(reason?: string): Promise<void>;
	// timeout ends a ringing call whose answer never came, locally and on
	// the server. It covers the lost terminal event: subscribing to the
	// stream cannot be done here, so the call self-heals on a timer.
	timeout(): void;
	handleIncoming(payload: unknown): void;
	handleAccepted(payload: unknown): void;
	handleEnded(payload: unknown): void;
	handleIce(payload: unknown): void;
	toggleMute(): void;
	toggleCamera(): void;
	// switchCamera cycles the local video input without renegotiating the
	// connection.
	switchCamera(): Promise<void>;
	// end stops the call on this side: it releases the media and the
	// connection, but it does not tell the server. Use hangup to end the
	// call for both sides.
	end(): void;
	// dismiss closes the notice of the finished call. The call itself is
	// over already.
	dismiss(): void;
	state(): CallView;
	subscribe(listener: () => void): () => void;
}

// eslint-disable-next-line max-lines-per-function -- the manager owns the whole call lifecycle; decomposition is a tracked follow-up.
export function createCallManager(
	api: CallApi,
	initialIceServers: RTCIceServer[] = [],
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

	// endCall closes the call: the running operations must not touch it any
	// more, and the media is released.
	const endCall = () => {
		ctx.generation += 1;
		releaseMedia(ctx);
		resetContext(ctx);
		notify();
	};

	return {
		start: (chatId: string) => startCall(ctx, api, chatId, notify),

		accept: () => acceptIncomingCall(ctx, api, notify),

		async reject() {
			// Only a call that waits for the answer can be rejected. A call
			// that is over keeps its reason and its phase.
			if (ctx.phase !== "incoming" || ctx.callId === undefined) return;

			// accept() is already asking for the media and may have reached
			// the server: rejecting now would cut the local side while the
			// server keeps an active call. The answer of accept() decides.
			if (ctx.accepting) return;

			const callId = ctx.callId;
			ctx.reason = "rejected";

			// The local side ends first: a network request that hangs must
			// not keep the media of a declined call alive.
			endCall();

			try {
				await api.rejectCall(api.token, callId);
			} catch {
				// Best effort: the ringing window ends the call anyway.
			}
		},

		async hangup(reason?: string) {
			// A call that was never there or is already over: there is
			// nothing to end, and nothing to report.
			if (ctx.phase === "idle" || ctx.phase === "ended") return;

			// The call is still being established: the server does not know
			// it yet. The end is remembered: as soon as the server answers,
			// the call is ended there too, or the other side rings until the
			// window runs out.
			if (ctx.callId === undefined) {
				ctx.reason = reason ?? "hangup";
				endCall();

				return;
			}

			const callId = ctx.callId;
			ctx.reason = reason ?? "hangup";

			// The media goes down at once. The server is told best-effort:
			// a request that hangs must not keep the camera on.
			endCall();

			try {
				await api.hangupCall(api.token, callId, reason);
			} catch {
				// The server ends a ringing call by its own timer.
			}
		},

		timeout() {
			if (ctx.phase !== "outgoing" && ctx.phase !== "incoming") return;

			// The answer never came and the event may have been lost: end
			// the call locally and tell the server so the other side does
			// not ring until its own window runs out.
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
			if (!isIncomingCallPayload(payload)) return;

			const data = payload;

			// A call that is already going on is not replaced: the user is
			// busy, and dropping the current call without telling the server
			// would leave the other side ringing.
			if (ctx.phase === "outgoing" || ctx.phase === "active") return;

			// A retried invite of the same ringing call must not reset the
			// accept in flight: the server may have accepted it already.
			if (ctx.phase === "incoming" && ctx.callId === data.callId) return;

			// The new call invalidates the running operations and releases
			// the old connection: a late answer must not touch it.
			ctx.generation += 1;
			releaseMedia(ctx);
			ctx.accepting = false;

			// The call waits for the user: the media is only asked for when
			// he accepts it. The servers of the peer wait for the same: the
			// connection is built with the union of both sides.
			ctx.callId = data.callId;
			ctx.chatId = data.chatId;
			ctx.peerId = data.from.id;
			ctx.peerNick = data.from.nick;
			ctx.pendingOffer = data.offer;
			ctx.remoteIce = data.iceServers;
			ctx.phase = "incoming";
			ctx.role = "callee";
			ctx.pendingCandidates = [];
			ctx.reason = undefined;
			// The state of the previous call must not leak into this one:
			// the microphone and the camera of a new call start on.
			ctx.muted = false;
			ctx.cameraOn = true;
			notify();
		},

		handleAccepted(payload: unknown) {
			if (!isAcceptedCallPayload(payload)) return;

			const data = payload;

			// The peer attached its own servers: they wait for the next
			// connection, the running one keeps the servers it was built
			// with.
			// NOTE(federated): the caller peer is already created (the
			// offer is needed for invite), so the saved remoteIce is not
			// applied to the running connection; that needs a
			// re-offer/restartIce — follow-up.
			if (data.iceServers !== undefined) {
				ctx.remoteIce = data.iceServers;
			}

			if (data.answer === undefined) {
				// The call was taken. When this tab is the one that accepted
				// it, the answer is on its way: nothing to do. When another
				// tab took it, this one closes its window.
				if (!ctx.accepting && ctx.phase === "incoming") {
					ctx.reason = "taken-elsewhere";
					endCall();
				}

				return;
			}

			// The answer belongs to the caller. It waits for the call it
			// belongs to: the answer can arrive before the client learned
			// the identifier of the call.
			ctx.pendingAnswer = { callId: data.callId, sdp: data.answer };

			applyPendingAnswer(ctx, api, notify);
		},

		handleEnded(payload: unknown) {
			if (!isEndedCallPayload(payload)) return;

			const data = payload as Record<string, unknown>;

			// The event of another call must not touch the current one. An
			// identifier this manager never saw belonged to another tab: a
			// tab that was not in the call must not show its ending.
			if (ctx.callId !== undefined && data.callId !== ctx.callId) {
				return;
			}
			// The same ending may arrive twice: the notice is news only once.
			if (data.callId === ctx.lastEndedCallId) return;
			// A call this tab never tracked is only adopted when the ending
			// names the peer (the reconcile passes it): an event of another
			// tab carries no peer, and a stale name must not be reported.
			if (ctx.callId === undefined && typeof data.peerId !== "string") {
				return;
			}

			settleEnded(ctx, notify, data);
		},

		handleIce(payload: unknown) {
			if (!isIceCallPayload(payload)) return;

			const data = payload as {
				callId?: string;
				candidate: RTCIceCandidateInit;
			};

			// The events of another call must not touch the current one. A
			// candidate that arrives before the identifier is buffered: when
			// no call is tracked yet it belongs to the pending answer or to
			// the call being established, but never to an idle manager with
			// nothing pending.
			if (ctx.callId === undefined) {
				if (
					data.callId !== undefined &&
					ctx.pendingAnswer !== undefined &&
					data.callId !== ctx.pendingAnswer.callId
				) {
					return;
				}

				if (ctx.phase === "idle" && ctx.pendingAnswer === undefined) return;
			} else if (data.callId !== undefined && data.callId !== ctx.callId) {
				return;
			}

			// A candidate can arrive before the description it belongs to.
			// It waits until the connection is ready. The queue is bounded:
			// a flood of candidates of an unanswered call must not grow the
			// memory without limit.
			if (!ctx.peer || !ctx.remoteReady) {
				if (ctx.pendingCandidates.length < MAX_PENDING_CANDIDATES) {
					ctx.pendingCandidates.push(data.candidate);
				}

				return;
			}

			// A candidate that does not apply is not worth an error: the
			// connection has other candidates.
			void ctx.peer.addIceCandidate(data.candidate).catch(() => undefined);
		},

		toggleMute() {
			ctx.muted = !ctx.muted;

			for (const track of ctx.localStream?.getAudioTracks() ?? []) {
				track.enabled = !ctx.muted;
			}

			notify();
		},

		toggleCamera() {
			ctx.cameraOn = !ctx.cameraOn;

			for (const track of ctx.localStream?.getVideoTracks() ?? []) {
				track.enabled = ctx.cameraOn;
			}

			notify();
		},

		async switchCamera() {
			await switchLocalCamera(ctx, notify);
		},

		end: endCall,

		dismiss() {
			// Only the notice of the finished call is closed: the call
			// itself is over. The state of the call goes with it: the next
			// call must not inherit the peer or the side of this one.
			if (ctx.phase !== "ended") return;

			ctx.phase = "idle";
			ctx.reason = undefined;
			ctx.callId = undefined;
			ctx.chatId = undefined;
			ctx.peerId = undefined;
			ctx.peerNick = undefined;
			ctx.role = undefined;
			notify();
		},

		state() {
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

// resetContext forgets the call. The reason of the last ending stays. The
// media and the queues are owned by releaseMedia: every caller releases
// them first.
function resetContext(ctx: CallContext) {
	ctx.phase = "idle";
	ctx.callId = undefined;
	ctx.chatId = undefined;
	ctx.peerId = undefined;
	ctx.peerNick = undefined;
	ctx.remoteIce = undefined;
	ctx.accepting = false;
	ctx.muted = false;
	ctx.cameraOn = true;
	ctx.canSwitchCamera = false;
	ctx.facingMode = undefined;
}

// startCall asks the server for a call and offers the local media. When the
// server refuses the call, the media and the connection are released.
//
// A call that is already going on is not replaced: the media and the
// connection of the old call would keep the camera busy, and the server
// refuses a second call anyway.
async function startCall(
	ctx: CallContext,
	api: CallApi,
	chatId: string,
	notify: () => void,
): Promise<void> {
	if (ctx.phase !== "idle" && ctx.phase !== "ended") {
		return;
	}

	const generation = ctx.generation + 1;
	ctx.generation = generation;
	ctx.accepting = false;
	ctx.reason = undefined;

	// The state of the previous call must not leak into the new one: the
	// identifier of the old call would send the new candidates to it, and a
	// muted microphone of the old call would lie about the new one.
	ctx.callId = undefined;
	ctx.chatId = undefined;
	ctx.peerId = undefined;
	ctx.peerNick = undefined;
	ctx.remoteIce = undefined;
	ctx.muted = false;
	ctx.cameraOn = true;
	releaseMedia(ctx);

	// The call starts before the first wait: the interface must see that the
	// call is on and must not offer a second one.
	ctx.phase = "outgoing";
	ctx.role = "caller";
	// The chat is known before the server assigns a call id; the panel uses
	// it to show the peer instead of an empty "Call with".
	ctx.chatId = chatId;
	notify();

	// The stream and the connection belong to this call only: they are
	// released on their own when another call takes over.
	let stream: MediaStream | undefined;
	let peer: RTCPeerConnection | undefined;

	try {
		const localIce = await loadIceServers(api);

		// The user may have ended the call while the servers were loading:
		// the camera must not be asked for after that.
		if (ctx.generation !== generation) return;

		stream = await acquireMedia();

		if (ctx.generation !== generation) {
			stopStream(stream);

			return;
		}

		// A device without a camera falls back to audio only: the own
		// preview must not claim a camera that is not there.
		ctx.cameraOn = stream.getVideoTracks().length > 0;
		ctx.localStream = stream;
		void refreshCameraCapability(ctx, notify, generation);
		ctx.iceServers = unionIceServers(localIce, ctx.remoteIce);
		peer = createPeer(ctx, api, notify, generation);
		ctx.peer = peer;
		attachLocalTracks(peer, stream);
		applyMediaState(ctx);

		const offer = await peer.createOffer();
		await peer.setLocalDescription(offer);

		const result = await api.startCall(api.token, chatId, offer.sdp ?? "");

		if (isICEConfig(result.iceServers)) {
			ctx.remoteIce = result.iceServers;
		}

		if (ctx.generation !== generation) {
			// The call is not wanted anymore: the server must end it too,
			// or the other side rings until the window runs out. The call
			// may be gone already: then there is nothing to end.
			stopStream(stream);
			peer?.close();

			await api
				.hangupCall(api.token, result.callId, "hangup")
				.catch(() => undefined);

			return;
		}

		ctx.callId = result.callId;
		ctx.chatId = chatId;
		// The answer is applied before the candidates are sent: the call
		// becomes active without waiting for a slow /ice request.
		applyPendingAnswer(ctx, api, notify);
		await flushOutgoingCandidates(ctx, api);
		notify();
	} catch (err) {
		if (ctx.generation !== generation) {
			// The call was ended or replaced while the request was in
			// flight: there is nothing to report.
			stopStream(stream);
			peer?.close();

			return;
		}

		releaseMedia(ctx);
		resetContext(ctx);
		notify();

		throw err;
	}
}

// acceptIncomingCall takes the call the user agreed to: it answers the offer
// and tells the server about it. The media is only asked for here, and it is
// released when the server refuses the call.
async function acceptIncomingCall(
	ctx: CallContext,
	api: CallApi,
	notify: () => void,
): Promise<void> {
	// Only a call that waits for the user can be taken. A second call of
	// accept() must not ask for the media again.
	if (ctx.phase !== "incoming" || ctx.accepting) return;
	if (ctx.callId === undefined || ctx.pendingOffer === undefined) return;

	const generation = ctx.generation + 1;
	ctx.generation = generation;
	const callId = ctx.callId;
	const offer = ctx.pendingOffer;

	// The server tells the other tabs of the same user that the call was
	// taken. The flag is set before the first await, because the event can
	// arrive while this tab is still preparing the answer.
	ctx.accepting = true;

	let stream: MediaStream | undefined;
	let peer: RTCPeerConnection | undefined;

	try {
		const localIce = await loadIceServers(api);

		if (ctx.generation !== generation) return;

		stream = await acquireMedia();

		if (ctx.generation !== generation) {
			stopStream(stream);

			return;
		}

		// The same audio-only fallback as in startCall: no camera, no
		// preview and no "turn the camera off" control.
		ctx.cameraOn = stream.getVideoTracks().length > 0;
		ctx.localStream = stream;
		void refreshCameraCapability(ctx, notify, generation);
		ctx.iceServers = unionIceServers(localIce, ctx.remoteIce);
		peer = createPeer(ctx, api, notify, generation);
		ctx.peer = peer;
		attachLocalTracks(peer, stream);
		applyMediaState(ctx);

		await peer.setRemoteDescription({ type: "offer", sdp: offer });
		ctx.remoteReady = true;
		await flushPendingCandidates(ctx);

		const answer = await peer.createAnswer();
		await peer.setLocalDescription(answer);

		const result = await api.acceptCall(api.token, callId, answer.sdp ?? "");

		if (isICEConfig(result.iceServers)) {
			ctx.remoteIce = result.iceServers;
		}

		if (ctx.generation !== generation) {
			// The call ended while the answer was prepared: this call
			// releases its own media and its own connection.
			stopStream(stream);
			peer?.close();

			return;
		}

		ctx.pendingOffer = undefined;
		ctx.phase = "active";
		notify();
	} catch (err) {
		if (ctx.generation !== generation) {
			// The call ended while the answer was prepared: there is
			// nothing to report.
			stopStream(stream);
			peer?.close();

			return;
		}

		// The camera or the microphone refused: the incoming call stays, so
		// the user can try again. Only the accepting flag is reset.
		if (stream === undefined) {
			notify();

			throw err;
		}

		releaseMedia(ctx);
		resetContext(ctx);
		notify();

		throw err;
	} finally {
		if (ctx.generation === generation) {
			ctx.accepting = false;
		}
	}
}
// loadIceServers reads the servers of the server. Without them the call only
// connects inside one network. The servers of the peer arrive with the
// signaling and are merged at the connection, not here.
async function loadIceServers(api: CallApi): Promise<ICEConfig> {
	try {
		return await api.getIceServers(api.token);
	} catch {
		return { stun: [], turn: [] };
	}
}

// acquireMedia asks for the camera and the microphone. A device without a
// camera still talks.
async function acquireMedia(): Promise<MediaStream> {
	try {
		return await navigator.mediaDevices.getUserMedia(MEDIA_CONSTRAINTS);
	} catch {
		return await navigator.mediaDevices.getUserMedia(AUDIO_ONLY_CONSTRAINTS);
	}
}

// switchLocalCamera cycles to the next video input and replaces the video
// sender's track. replaceTrack keeps the same m-line, so no renegotiation is
// needed while the call is active.
async function switchLocalCamera(
	ctx: CallContext,
	notify: () => void,
): Promise<void> {
	const stream = ctx.localStream;
	if (stream === undefined) return;

	// The call may end while the browser waits for permission or for the
	// device: every await below has to prove the call is still the one this
	// switch started for, otherwise the fresh capture leaks past hangup.
	const generation = ctx.generation;
	const stillActive = () =>
		ctx.generation === generation && ctx.localStream === stream;

	const devices = (await navigator.mediaDevices.enumerateDevices()).filter(
		(device) => device.kind === "videoinput",
	);
	if (!stillActive()) return;
	if (devices.length < 2) return;

	const current = stream.getVideoTracks()[0];
	const currentId = current?.getSettings().deviceId;
	const index = Math.max(
		0,
		devices.findIndex((device) => device.deviceId === currentId),
	);
	const next = devices[(index + 1) % devices.length];

	const wasEnabled = ctx.cameraOn;
	const replacement = await navigator.mediaDevices.getUserMedia({
		video: { deviceId: { exact: next.deviceId } },
		audio: false,
	});
	if (!stillActive()) {
		for (const track of replacement.getTracks()) track.stop();

		return;
	}
	const newTrack = replacement.getVideoTracks()[0];
	if (newTrack === undefined) {
		for (const track of replacement.getTracks()) track.stop();

		return;
	}
	newTrack.enabled = wasEnabled;

	const sender = ctx.peer
		?.getSenders()
		.find((candidate) => candidate.track?.kind === "video");
	const oldTrack = sender?.track ?? null;
	if (sender !== undefined) {
		try {
			await sender.replaceTrack(newTrack);
		} catch (error) {
			newTrack.stop();
			throw error;
		}
		if (!stillActive()) {
			// The switch outlived its call: a new one may already use
			// this context, so it stays untouched. The sender is rolled
			// back best-effort and the fresh capture is dropped.
			try {
				await sender.replaceTrack(oldTrack);
			} catch {
				// Best-effort: the peer is gone anyway.
			}
			newTrack.stop();

			return;
		}
	}

	for (const track of stream.getVideoTracks()) {
		stream.removeTrack(track);
		track.stop();
	}
	stream.addTrack(newTrack);

	ctx.cameraOn = wasEnabled;
	ctx.facingMode =
		newTrack.getSettings().facingMode === "environment"
			? "environment"
			: "user";
	notify();
}

// refreshCameraCapability updates the controls after the camera permission is
// known. enumerateDevices needs that permission for the full device list.
async function refreshCameraCapability(
	ctx: CallContext,
	notify: () => void,
	generation: number,
): Promise<void> {
	if (ctx.generation !== generation) return;

	if (ctx.localStream?.getVideoTracks().length === 0) {
		ctx.canSwitchCamera = false;
		ctx.facingMode = undefined;
		notify();

		return;
	}

	try {
		const devices = await navigator.mediaDevices.enumerateDevices();
		if (ctx.generation !== generation) return;
		ctx.canSwitchCamera =
			devices.filter((device) => device.kind === "videoinput").length > 1;
		const settings = ctx.localStream
			?.getVideoTracks()[0]
			?.getSettings() as MediaTrackSettings & { facingMode?: string };
		ctx.facingMode =
			settings?.facingMode === "environment" ? "environment" : "user";
	} catch {
		if (ctx.generation !== generation) return;
		ctx.canSwitchCamera = false;
	}
	notify();
}

// attachLocalTracks puts the microphone and the camera into the connection.
function attachLocalTracks(peer: RTCPeerConnection, stream: MediaStream) {
	for (const track of stream.getTracks()) {
		peer.addTrack(track, stream);
	}
}

// applyMediaState makes the tracks match the interface: the microphone is
// muted and the camera is off when the state says so. Without it a stream
// captured after a muted call would transmit while the UI shows "unmute".
function applyMediaState(ctx: CallContext) {
	for (const track of ctx.localStream?.getAudioTracks() ?? []) {
		track.enabled = !ctx.muted;
	}

	for (const track of ctx.localStream?.getVideoTracks() ?? []) {
		track.enabled = ctx.cameraOn;
	}
}

// applyPendingAnswer hands the answer to the connection of the caller. The
// answer of a call the manager does not follow is ignored.
function applyPendingAnswer(
	ctx: CallContext,
	api: CallApi,
	notify: () => void,
) {
	const pending = ctx.pendingAnswer;
	if (pending === undefined) return;
	if (ctx.phase !== "outgoing" || ctx.callId !== pending.callId) return;
	if (!ctx.peer) return;

	const generation = ctx.generation;
	const peer = ctx.peer;

	ctx.pendingAnswer = undefined;

	void (async () => {
		try {
			await peer.setRemoteDescription({ type: "answer", sdp: pending.sdp });
		} catch {
			// The connection refused the answer: the call cannot go on. End
			// it locally instead of waiting for the server window, and tell
			// the server so the other side does not stay in a ghost call.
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

// flushPendingCandidates hands the connection the candidates that arrived
// before the description of the other side. One broken candidate must not
// drop the rest.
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

// flushOutgoingCandidates sends the candidates the caller collected before the
// server answered with the identifier of the call. A network error on one
// candidate must not fail the call.
async function flushOutgoingCandidates(ctx: CallContext, api: CallApi) {
	if (ctx.callId === undefined) return;

	const generation = ctx.generation;
	const callId = ctx.callId;
	const queued = ctx.outgoingCandidates;
	ctx.outgoingCandidates = [];

	for (const candidate of queued) {
		// The call may have ended mid-flush: never send stale candidates.
		if (ctx.generation !== generation) return;
		try {
			await api.sendCallIce(api.token, callId, candidate);
		} catch {
			// The connection has other candidates.
		}
	}
}

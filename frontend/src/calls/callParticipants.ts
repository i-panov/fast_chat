import { type Participant, Track } from "livekit-client";
import type { CallView } from "./callTypes.ts";

// CallParticipant is the single shape the call stage renders. The direct
// call adapter fills stream, the group adapter fills videoTrack; the stage
// never needs to know which transport produced the call.
export interface CallParticipant {
	id: string;
	name: string;
	isLocal: boolean;
	isSpeaking: boolean;
	isMicEnabled: boolean;
	isCameraEnabled: boolean;
	stream?: MediaStream;
	videoTrack?: Track;
	screenShareTrack?: Track;
	isScreenSharing?: boolean;
	encrypted?: boolean;
}

function hasLiveVideo(stream: MediaStream | undefined): boolean {
	return (
		stream
			?.getVideoTracks()
			.some((track) => track.enabled && track.readyState === "live") ?? false
	);
}

// directParticipants maps the 1-1 CallView to the shared shape. The remote
// camera/microphone state is not signalled by the peer, so it is derived from
// the received tracks.
export function directParticipants(
	call: Pick<
		CallView,
		| "localStream"
		| "remoteStream"
		| "peerId"
		| "peerNick"
		| "muted"
		| "cameraOn"
	>,
	me: { id: string; name: string },
	peer?: { id: string; name: string },
): CallParticipant[] {
	const local: CallParticipant = {
		id: me.id,
		name: me.name,
		isLocal: true,
		isSpeaking: false,
		isMicEnabled: !call.muted,
		isCameraEnabled: call.cameraOn && hasLiveVideo(call.localStream),
		stream: call.localStream,
	};

	const peerId = call.peerId ?? peer?.id;
	const remote: CallParticipant | null =
		peerId === undefined || peerId === ""
			? null
			: {
					id: peerId,
					name: call.peerNick ?? peer?.name ?? "",
					isLocal: false,
					isSpeaking: false,
					isMicEnabled: true,
					isCameraEnabled: hasLiveVideo(call.remoteStream),
					stream: call.remoteStream,
				};

	return remote === null ? [local] : [local, remote];
}

// groupParticipants maps LiveKit participants to the shared shape. The local
// participant is kept first so the filmstrip can show it first without an
// extra sort in the UI.
export function groupParticipants(
	participants: Participant[],
): CallParticipant[] {
	const mapped = participants.map((participant): CallParticipant => {
		const cameraTrack = participant.getTrackPublication(
			Track.Source.Camera,
		)?.videoTrack;
		const screenShareTrack = participant.getTrackPublication(
			Track.Source.ScreenShare,
		)?.videoTrack;
		const isScreenSharing = participant.isScreenShareEnabled;

		return {
			id: participant.identity,
			name: participant.name || participant.identity,
			isLocal: participant.isLocal,
			isSpeaking: participant.isSpeaking,
			isMicEnabled: participant.isMicrophoneEnabled,
			isCameraEnabled: participant.isCameraEnabled || isScreenSharing,
			videoTrack: screenShareTrack ?? cameraTrack,
			screenShareTrack,
			isScreenSharing,
			encrypted: participant.isEncrypted,
		};
	});

	const local = mapped.find((participant) => participant.isLocal);

	return local === undefined
		? mapped
		: [local, ...mapped.filter((participant) => !participant.isLocal)];
}

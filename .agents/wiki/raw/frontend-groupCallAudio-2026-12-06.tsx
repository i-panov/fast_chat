import { type Participant, Track } from "livekit-client";
import { useAttachedTrack } from "./useAttachedTrack.ts";

// AudioParticipant keeps one remote microphone attached to a hidden audio
// element. It lives outside the full-screen modal, so audio survives
// minimization, the video cap and audio-only mode.
function AudioParticipant({ participant }: { participant: Participant }) {
	const track = participant.getTrackPublication(
		Track.Source.Microphone,
	)?.audioTrack;
	const ref = useAttachedTrack<HTMLAudioElement>(track);

	return (
		// biome-ignore lint/a11y/useMediaCaption: live call audio has no caption track
		<audio ref={ref} autoPlay />
	);
}

// GroupCallAudio renders the remote audio independently of the visual tiles.
// A participant without a video slot, an audio-only call and a minimized
// overlay all keep producing sound.
export function GroupCallAudio({
	participants,
}: {
	participants: Participant[];
}) {
	return (
		<>
			{participants
				.filter((participant) => !participant.isLocal)
				.map((participant) => (
					<AudioParticipant
						key={participant.identity}
						participant={participant}
					/>
				))}
		</>
	);
}

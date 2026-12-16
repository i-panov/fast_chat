export type CallQuality = "poor" | "lost" | "good";

export function isWeakCallDevice(cores: number, memory: number): boolean {
	return cores <= 4 || memory <= 4;
}

export function nextVideoCap(
	quality: CallQuality,
	baseCap: number,
): { videoCap: number; lowQuality: boolean } {
	if (quality === "poor") return { videoCap: 4, lowQuality: true };
	if (quality === "lost") return { videoCap: 1, lowQuality: true };
	return { videoCap: baseCap, lowQuality: false };
}

export interface VideoPolicyParticipant {
	identity: string;
	isLocal: boolean;
}

// orderRemoteParticipants puts active speakers first so the video cap keeps
// them subscribed before other remote participants.
export function orderRemoteParticipants<T extends VideoPolicyParticipant>(
	participants: readonly T[],
	activeSpeakerIds: readonly string[],
): T[] {
	const active = new Set(activeSpeakerIds);
	return participants
		.filter((participant) => !participant.isLocal)
		.sort((a, b) => {
			const aActive = active.has(a.identity) ? 0 : 1;
			const bActive = active.has(b.identity) ? 0 : 1;
			return aActive - bActive;
		});
}

// selectVisibleVideoParticipants sorts active speakers first and caps remote
// video subscriptions at the current quality step.
export function selectVisibleVideoParticipants(params: {
	participants: readonly VideoPolicyParticipant[];
	activeSpeakerIds: readonly string[];
	cap: number;
}): string[] {
	return orderRemoteParticipants(params.participants, params.activeSpeakerIds)
		.slice(0, Math.max(0, params.cap))
		.map((participant) => participant.identity);
}

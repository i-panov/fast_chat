import type { Participant } from "livekit-client";
import type { GroupCall, GroupCallKeyEvent } from "./api.ts";

export type GroupCallPhaseState =
	"idle" | "joining" | "active" | "moved" | "ended" | "error";

export type MediaWarning = "microphone" | "camera" | "both" | null;

export interface UseGroupCallResult {
	phase: GroupCallPhaseState;
	call: GroupCall | null;
	error: string | null;
	participants: Participant[];
	micEnabled: boolean;
	cameraEnabled: boolean;
	screenShareEnabled?: boolean;
	encrypted: boolean;
	mediaWarning: MediaWarning;
	audioOnly: boolean;
	activeSpeakerIds: string[];
	videoCap: number;
	videoParticipantIds: string[];
	canSwitchCamera?: boolean;
	facingMode?: "user" | "environment";
	toggleAudioOnly: () => Promise<void>;
	join: () => Promise<void>;
	leave: () => Promise<void>;
	setMicEnabled: (enabled: boolean) => Promise<void>;
	setCameraEnabled: (enabled: boolean) => Promise<void>;
	setScreenShareEnabled?: (enabled: boolean) => Promise<void>;
	switchCamera?: () => Promise<void>;
	handleCallUpdate: (call: GroupCall, event: string) => Promise<void>;
	handleKeyEvent: (payload: GroupCallKeyEvent) => Promise<void>;
}

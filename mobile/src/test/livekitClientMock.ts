export const ConnectionQuality = {
	Excellent: "excellent",
	Good: "good",
	Poor: "poor",
	Lost: "lost",
};

export const DisconnectReason = {
	UNKNOWN_REASON: "UNKNOWN_REASON",
	CLIENT_INITIATED: "CLIENT_INITIATED",
	DUPLICATE_IDENTITY: "DUPLICATE_IDENTITY",
	SERVER_SHUTDOWN: "SERVER_SHUTDOWN",
	PARTICIPANT_REMOVED: "PARTICIPANT_REMOVED",
	ROOM_DELETED: "ROOM_DELETED",
	STATE_MISMATCH: "STATE_MISMATCH",
	JOIN_FAILURE: "JOIN_FAILURE",
	SIGNAL_CLOSE: "SIGNAL_CLOSE",
};

export const RoomEvent = {
	Connected: "connected",
	Reconnecting: "reconnecting",
	Reconnected: "reconnected",
	Disconnected: "disconnected",
	ParticipantConnected: "participantConnected",
	ParticipantDisconnected: "participantDisconnected",
	TrackPublished: "trackPublished",
	TrackUnpublished: "trackUnpublished",
	TrackSubscribed: "trackSubscribed",
	TrackUnsubscribed: "trackUnsubscribed",
	TrackMuted: "trackMuted",
	TrackUnmuted: "trackUnmuted",
	ActiveSpeakersChanged: "activeSpeakersChanged",
	ConnectionQualityChanged: "connectionQualityChanged",
	ParticipantEncryptionStatusChanged: "participantEncryptionStatusChanged",
	EncryptionError: "encryptionError",
	SignalConnected: "signalConnected",
	LocalTrackPublished: "localTrackPublished",
	LocalTrackUnpublished: "localTrackUnpublished",
};

export const ParticipantEvent = {
	LocalTrackPublished: "localTrackPublished",
	LocalTrackUnpublished: "localTrackUnpublished",
};

export const EncryptionEvent = {
	ParticipantEncryptionStatusChanged: "participantEncryptionStatusChanged",
	EncryptionError: "encryptionError",
};

export const Track = {
	Source: {
		Camera: "camera",
		Microphone: "microphone",
		ScreenShare: "screen_share",
	},
};

function makeParticipant(identity: string) {
	return {
		identity,
		name: identity,
		isLocal: true,
		isMicrophoneEnabled: true,
		isCameraEnabled: true,
		isEncrypted: true,
		isE2EEEnabled: true,
		on() {
			return this;
		},
		getTrackPublication() {
			return undefined;
		},
		async setScreenShareEnabled() {},
	};
}

export class BaseKeyProvider {
	options: Record<string, unknown>;
	constructor(options: Record<string, unknown> = {}) {
		this.options = options;
	}
	getOptions() {
		return this.options;
	}
	onSetEncryptionKey() {}
	async ratchetKey() {}
}

export class Room {
	options: Record<string, unknown>;
	localParticipant = makeParticipant("local");
	remoteParticipants = new Map<string, ReturnType<typeof makeParticipant>>();
	constructor(options: Record<string, unknown> = {}) {
		this.options = options;
	}
	on() {
		return this;
	}
	async connect(): Promise<void> {}
	async disconnect(): Promise<void> {}
	async setE2EEEnabled(): Promise<void> {}
}

export const RemoteVideoTrack = class RemoteVideoTrack {};
export const LocalVideoTrack = class LocalVideoTrack {};
export const TrackEvent = { Restarted: "restarted" };

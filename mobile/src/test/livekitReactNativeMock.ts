import React from "react";

export function registerGlobals(): void {}

export const AudioSession = {
	configureAudio: async () => undefined,
	startAudioSession: async () => undefined,
	stopAudioSession: async () => undefined,
	setDefaultRemoteAudioTrackVolume: async () => undefined,
	getAudioOutputs: async () => [],
	selectAudioOutput: async () => undefined,
	showAudioRoutePicker: async () => undefined,
};

export class RNKeyProvider {
	options: Record<string, unknown>;
	constructor(options: Record<string, unknown> = {}) {
		this.options = options;
	}
	async setSharedKey(_key: Uint8Array, _keyIndex?: number): Promise<void> {}
	async setKey(
		_participantId: string,
		_key: Uint8Array,
		_keyIndex?: number,
	): Promise<void> {}
	getLatestKeyIndex(): number {
		return 0;
	}
	dispose(): void {}
}

export class RNE2EEManager {
	setParticipantCryptorEnabled(): void {}
}

export function VideoTrack(props: Record<string, unknown>) {
	return React.createElement("VideoTrack", props);
}

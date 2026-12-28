export const RecordingPresets = {
	HIGH_QUALITY: { extension: ".m4a" },
	LOW_QUALITY: { extension: ".m4a" },
};

export async function requestRecordingPermissionsAsync() {
	return { granted: true, status: "granted" };
}

export async function setAudioModeAsync(_mode: unknown): Promise<void> {}

export function useAudioRecorder(_options?: unknown) {
	return {
		uri: null as string | null,
		prepareToRecordAsync: async () => undefined,
		record: () => undefined,
		stop: async () => undefined,
	};
}

export function useAudioRecorderState(_recorder?: unknown, _interval?: number) {
	return { isRecording: false, durationMillis: 0 };
}

export function useAudioPlayer(_source?: unknown) {
	return {
		play: () => undefined,
		pause: () => undefined,
		replace: (_source: unknown) => undefined,
		seekTo: async (_seconds: number) => undefined,
	};
}

export function useAudioPlayerStatus(_player?: unknown) {
	return {
		playing: false,
		currentTime: 0,
		duration: 0,
		didJustFinish: false,
		isLoaded: false,
	};
}

export const AudioModule = {
	requestRecordingPermissionsAsync,
};

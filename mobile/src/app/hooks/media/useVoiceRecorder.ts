import {
	RecordingPresets,
	requestRecordingPermissionsAsync,
	setAudioModeAsync,
	useAudioRecorder,
} from "expo-audio";
import { useCallback, useEffect, useRef, useState } from "react";
import { translate } from "../../../i18n/store.ts";

const MAX_RECORD_SECONDS = 300;
const ELAPSED_TICK_MS = 250;

export interface RecordedVoiceFile {
	uri: string;
	name: string;
	mimeType: string;
}

export function useVoiceRecorder(
	onRecorded: (file: RecordedVoiceFile) => void | Promise<void>,
	onError?: (message: string) => void,
) {
	const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
	const [requesting, setRequesting] = useState(false);
	const [active, setActive] = useState(false);
	const [elapsedMs, setElapsedMs] = useState(0);
	const activeRef = useRef(false);
	const busyRef = useRef(false);
	const startedAtRef = useRef(0);

	const resetAudioMode = useCallback(async (): Promise<void> => {
		try {
			await setAudioModeAsync({
				allowsRecording: false,
				playsInSilentMode: true,
			});
		} catch {
			// Best-effort: the recording itself is already finished.
		}
	}, []);

	const stop = useCallback(
		async (discard: boolean): Promise<void> => {
			if (!activeRef.current || busyRef.current) return;
			busyRef.current = true;
			try {
				await recorder.stop();
				const uri = recorder.uri;
				const elapsed = Date.now() - startedAtRef.current;
				activeRef.current = false;
				setActive(false);
				setElapsedMs(0);
				await resetAudioMode();
				if (discard) return;
				if (elapsed < 1000 || uri === null) {
					onError?.(translate("input.recordTooShort"));
					return;
				}
				const seconds = Math.max(1, Math.round(elapsed / 1000));
				await onRecorded({
					uri,
					name: `voice-${seconds}s.m4a`,
					mimeType: "audio/mp4",
				});
			} catch (err) {
				console.warn("voice recording stop failed", err);
				activeRef.current = false;
				setActive(false);
				setElapsedMs(0);
				await resetAudioMode();
				onError?.(translate("input.recordFailed"));
			} finally {
				busyRef.current = false;
			}
		},
		[onError, onRecorded, recorder, resetAudioMode],
	);

	const start = useCallback(async (): Promise<void> => {
		if (activeRef.current || busyRef.current) return;
		busyRef.current = true;
		setRequesting(true);
		try {
			const permission = await requestRecordingPermissionsAsync();
			if (!permission.granted) {
				onError?.(translate("input.recordDenied"));
				return;
			}
			await setAudioModeAsync({
				allowsRecording: true,
				playsInSilentMode: true,
			});
			await recorder.prepareToRecordAsync();
			recorder.record();
			startedAtRef.current = Date.now();
			setElapsedMs(0);
			activeRef.current = true;
			setActive(true);
		} catch (err) {
			console.warn("voice recording start failed", err);
			await resetAudioMode();
			onError?.(translate("input.recordFailed"));
		} finally {
			busyRef.current = false;
			setRequesting(false);
		}
	}, [onError, recorder, resetAudioMode]);

	useEffect(() => {
		if (!active) return;
		const timer = setInterval(() => {
			const elapsed = Date.now() - startedAtRef.current;
			setElapsedMs(elapsed);
			if (elapsed >= MAX_RECORD_SECONDS * 1000) {
				void stop(false);
			}
		}, ELAPSED_TICK_MS);
		return () => clearInterval(timer);
	}, [active, stop]);

	useEffect(() => {
		return () => {
			if (activeRef.current) {
				activeRef.current = false;
				void recorder.stop().catch(() => undefined);
			}
		};
	}, [recorder]);

	return {
		start,
		stop,
		requesting,
		active,
		elapsedMs,
	};
}

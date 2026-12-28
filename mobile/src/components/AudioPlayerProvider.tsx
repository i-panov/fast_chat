import { Ionicons } from "@expo/vector-icons";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "../i18n/store.ts";
import { colors, fontSizes, spacing } from "../platform/theme.ts";

export interface AudioTrack {
	id: string;
	uri: string;
	name: string;
	fallbackDuration?: number;
}

interface AudioPlaybackState {
	id: string;
	uri: string;
	name: string;
	playing: boolean;
	currentTime: number;
	duration: number;
}

interface AudioPlaybackContextValue {
	current: AudioPlaybackState | null;
	toggle: (track: AudioTrack) => void;
	stop: () => void;
}

const AudioPlaybackContext = createContext<AudioPlaybackContextValue | null>(
	null,
);

// The single app-level audio player survives chat navigation: leaving a chat
// unmounts its bubbles but must not stop or forget what is playing.
export function AudioPlayerProvider({ children }: { children: ReactNode }) {
	const player = useAudioPlayer(null);
	const status = useAudioPlayerStatus(player);
	const [track, setTrack] = useState<AudioTrack | null>(null);
	const restartedRef = useRef(false);

	useEffect(() => {
		if (status.didJustFinish && !restartedRef.current) {
			restartedRef.current = true;
			void player.seekTo(0);
		} else if (!status.didJustFinish && status.playing) {
			restartedRef.current = false;
		}
	}, [player, status.didJustFinish, status.playing]);

	const toggle = useCallback(
		(next: AudioTrack) => {
			if (track !== null && track.id === next.id) {
				if (status.playing) player.pause();
				else player.play();
				return;
			}
			if (track !== null) player.pause();
			player.replace(next.uri);
			player.play();
			setTrack(next);
		},
		[player, status.playing, track],
	);

	const stop = useCallback(() => {
		player.pause();
		void player.seekTo(0).catch(() => undefined);
		setTrack(null);
	}, [player]);

	const current = useMemo<AudioPlaybackState | null>(() => {
		if (track === null) return null;
		return {
			id: track.id,
			uri: track.uri,
			name: track.name,
			playing: status.playing,
			currentTime: status.currentTime,
			duration:
				status.duration > 0 ? status.duration : (track.fallbackDuration ?? 0),
		};
	}, [status.currentTime, status.duration, status.playing, track]);

	const value = useMemo<AudioPlaybackContextValue>(
		() => ({ current, toggle, stop }),
		[current, stop, toggle],
	);

	return (
		<AudioPlaybackContext.Provider value={value}>
			{children}
		</AudioPlaybackContext.Provider>
	);
}

export function useAudioPlayback(): AudioPlaybackContextValue {
	const context = useContext(AudioPlaybackContext);
	if (context === null) {
		throw new Error("useAudioPlayback must be used inside AudioPlayerProvider");
	}
	return context;
}

// Resets the single app-level player when the account scope changes or the
// local lock engages, so audio from a previous/locked session never continues.
export function useResetAudioOnKey(key: string | null): void {
	const { stop } = useAudioPlayback();
	const mountedRef = useRef(false);
	useEffect(() => {
		void key;
		if (!mountedRef.current) {
			mountedRef.current = true;
			return;
		}
		stop();
	}, [key, stop]);
}

export function AudioPlaybackBar() {
	const { t } = useI18n();
	const { current, toggle, stop } = useAudioPlayback();
	if (current === null) return null;
	return (
		<View testID="audio-playback-bar" style={styles.bar}>
			<Pressable
				testID="audio-playback-toggle"
				style={styles.button}
				accessibilityLabel={current.playing ? t("Pause") : t("Play")}
				onPress={() =>
					toggle({
						id: current.id,
						uri: current.uri,
						name: current.name,
					})
				}
			>
				<Ionicons
					name={current.playing ? "pause" : "play"}
					size={18}
					color={colors.text}
				/>
			</Pressable>
			<Text style={styles.name} numberOfLines={1}>
				{current.name}
			</Text>
			<Pressable
				testID="audio-playback-close"
				style={styles.button}
				accessibilityLabel={t("Close")}
				onPress={stop}
			>
				<Ionicons name="close" size={18} color={colors.muted} />
			</Pressable>
		</View>
	);
}

const styles = StyleSheet.create({
	bar: {
		flexDirection: "row",
		alignItems: "center",
		gap: spacing.sm,
		backgroundColor: colors.surfaceRaised,
		borderTopWidth: 1,
		borderTopColor: colors.border,
		paddingHorizontal: spacing.md,
		paddingVertical: spacing.sm,
	},
	button: {
		width: 36,
		height: 36,
		alignItems: "center",
		justifyContent: "center",
	},
	name: { flex: 1, color: colors.text, fontSize: fontSizes.sm },
});

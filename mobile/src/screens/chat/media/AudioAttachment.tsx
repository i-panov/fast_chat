import { Ionicons } from "@expo/vector-icons";
import type { FileInfo } from "@fastchat/shared/types/api";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { useEffect, useRef } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileAudioWaveform } from "../../../app/hooks/media/useMobileAudioWaveform.ts";
import { useI18n } from "../../../i18n/store.ts";
import {
	clearActiveAudioPlayback,
	pauseOtherAudioPlayback,
	setActiveAudioPlayback,
	updateActiveAudioPlayback,
} from "../../../platform/audioPlayback.ts";
import { colors, fontSizes, radii, spacing } from "../../../platform/theme.ts";

interface AudioAttachmentProps {
	uri: string;
	file: FileInfo;
}

const VOICE_NAME_RE = /^voice-(\d+)s\./;
const WAVEFORM_BARS = 28;

function formatSeconds(total: number): string {
	const seconds = Math.max(0, Math.floor(total));
	const minutes = Math.floor(seconds / 60);
	const rest = seconds % 60;
	return `${minutes}:${String(rest).padStart(2, "0")}`;
}

function WaveformBars({
	peaks,
	progress,
	testID,
}: {
	peaks: number[];
	progress: number;
	testID: string;
}) {
	const bars: React.ReactNode[] = [];
	let position = 0;
	const total = peaks.length;
	for (const peak of peaks) {
		position += 1;
		const played = position / total <= progress;
		bars.push(
			<View
				key={`${position}-${peak.toFixed(3)}`}
				style={[
					styles.waveBar,
					{ height: Math.max(2, Math.round(peak * 22)) },
					played ? styles.waveBarPlayed : null,
				]}
			/>,
		);
	}
	return (
		<View testID={testID} style={styles.waveform}>
			{bars}
		</View>
	);
}

export function AudioAttachment({ uri, file }: AudioAttachmentProps) {
	const { t } = useI18n();
	const player = useAudioPlayer(uri);
	const status = useAudioPlayerStatus(player);
	const peaks = useMobileAudioWaveform(uri, WAVEFORM_BARS);
	const restartedRef = useRef(false);

	useEffect(() => {
		// A finished track rewinds before the next play so the second tap
		// starts from the beginning instead of doing nothing.
		if (status.didJustFinish && !restartedRef.current) {
			restartedRef.current = true;
			void player.seekTo(0);
		} else if (!status.didJustFinish && status.playing) {
			restartedRef.current = false;
		}
	}, [player, status.didJustFinish, status.playing]);

	const voiceMatch = VOICE_NAME_RE.exec(file.originalName);
	const voiceSeconds = voiceMatch?.[1];
	const label =
		voiceSeconds === undefined
			? file.originalName
			: `${t("input.recordVoice")} · ${voiceSeconds}s`;
	const duration =
		status.duration > 0
			? status.duration
			: voiceSeconds === undefined
				? 0
				: Number(voiceSeconds);

	const progress =
		duration > 0 ? Math.min(1, Math.max(0, status.currentTime / duration)) : 0;

	useEffect(() => {
		if (status.playing) {
			setActiveAudioPlayback({
				id: file.id,
				name: label,
				playing: true,
				play: () => player.play(),
				pause: () => player.pause(),
				stop: () => {
					player.pause();
					clearActiveAudioPlayback(file.id);
				},
			});
			return;
		}
		updateActiveAudioPlayback(file.id, { playing: false });
	}, [file.id, label, player, status.playing]);

	useEffect(() => {
		return () => clearActiveAudioPlayback(file.id);
	}, [file.id]);

	const toggle = (): void => {
		if (status.playing) {
			player.pause();
		} else {
			pauseOtherAudioPlayback(file.id);
			player.play();
		}
	};

	return (
		<Pressable
			testID={`audio-attachment-${file.id}`}
			style={styles.row}
			accessibilityRole="button"
			accessibilityLabel={label}
			accessibilityState={{ selected: status.playing }}
			onPress={toggle}
		>
			<View style={styles.playButton}>
				<Ionicons
					name={status.playing ? "pause" : "play"}
					size={16}
					color={colors.text}
				/>
			</View>
			<View style={styles.info}>
				<Text style={styles.name} numberOfLines={1}>
					{label}
				</Text>
				<View style={styles.metaRow}>
					{peaks !== null ? (
						<WaveformBars
							peaks={peaks}
							progress={progress}
							testID={`audio-waveform-${file.id}`}
						/>
					) : (
						<Ionicons
							name="musical-notes-outline"
							size={18}
							color={colors.accent}
						/>
					)}
					{duration > 0 ? (
						<Text style={styles.time}>
							{status.playing || status.currentTime > 0
								? `${formatSeconds(status.currentTime)} / ${formatSeconds(duration)}`
								: formatSeconds(duration)}
						</Text>
					) : null}
				</View>
			</View>
		</Pressable>
	);
}

const styles = StyleSheet.create({
	row: {
		flexDirection: "row",
		alignItems: "center",
		gap: spacing.sm,
		backgroundColor: colors.surfaceRaised,
		borderRadius: radii.md,
		borderWidth: 1,
		borderColor: colors.border,
		paddingHorizontal: spacing.md,
		paddingVertical: spacing.sm,
		marginTop: spacing.xs,
		minWidth: 200,
	},
	playButton: {
		width: 36,
		height: 36,
		borderRadius: 18,
		backgroundColor: colors.ownBubble,
		alignItems: "center",
		justifyContent: "center",
	},
	info: { flexShrink: 1, minWidth: 0, gap: 4 },
	name: { color: colors.text, fontSize: fontSizes.sm, fontWeight: "600" },
	metaRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
	waveform: {
		flexDirection: "row",
		alignItems: "center",
		gap: 1.5,
		height: 22,
	},
	waveBar: { width: 2, borderRadius: 1, backgroundColor: colors.muted },
	waveBarPlayed: { backgroundColor: colors.accent },
	time: { color: colors.muted, fontSize: fontSizes.xs },
});

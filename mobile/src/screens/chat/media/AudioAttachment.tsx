import { Ionicons } from "@expo/vector-icons";
import type { FileInfo } from "@fastchat/shared/types/api";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileAudioWaveform } from "../../../app/hooks/media/useMobileAudioWaveform.ts";
import { useAudioPlayback } from "../../../components/AudioPlayerProvider.tsx";
import { useI18n } from "../../../i18n/store.ts";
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
	const { current, toggle } = useAudioPlayback();
	const peaks = useMobileAudioWaveform(uri, WAVEFORM_BARS);
	const voiceMatch = VOICE_NAME_RE.exec(file.originalName);
	const voiceSeconds = voiceMatch?.[1];
	const label =
		voiceSeconds === undefined
			? file.originalName
			: `${t("input.recordVoice")} · ${voiceSeconds}s`;
	const isCurrent = current?.id === file.id;
	const playing = isCurrent && current.playing;
	const currentTime = isCurrent ? current.currentTime : 0;
	const duration =
		isCurrent && current.duration > 0
			? current.duration
			: voiceSeconds === undefined
				? 0
				: Number(voiceSeconds);
	const progress =
		duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0;

	return (
		<Pressable
			testID={`audio-attachment-${file.id}`}
			style={styles.row}
			accessibilityRole="button"
			accessibilityLabel={label}
			accessibilityState={{ selected: playing }}
			onPress={() =>
				toggle({
					id: file.id,
					uri,
					name: label,
					fallbackDuration:
						voiceSeconds === undefined ? undefined : Number(voiceSeconds),
				})
			}
		>
			<View style={styles.playButton}>
				<Ionicons
					name={playing ? "pause" : "play"}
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
							{playing || currentTime > 0
								? `${formatSeconds(currentTime)} / ${formatSeconds(duration)}`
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

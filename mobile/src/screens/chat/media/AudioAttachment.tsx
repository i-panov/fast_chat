import { Ionicons } from "@expo/vector-icons";
import type { FileInfo } from "@fastchat/shared/types/api";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { useEffect, useRef } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileAudioWaveform } from "../../../app/hooks/media/useMobileAudioWaveform.ts";
import { useI18n } from "../../../i18n/store.ts";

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

function WaveformBars({ peaks, testID }: { peaks: number[]; testID: string }) {
	const bars: React.ReactNode[] = [];
	let position = 0;
	for (const peak of peaks) {
		position += 1;
		bars.push(
			<View
				key={`${position}-${peak.toFixed(3)}`}
				style={[styles.waveBar, { height: Math.max(2, Math.round(peak * 22)) }]}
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

	const toggle = (): void => {
		if (status.playing) {
			player.pause();
		} else {
			player.play();
		}
	};

	return (
		<Pressable
			testID={`audio-attachment-${file.id}`}
			style={styles.row}
			onPress={toggle}
		>
			<View style={styles.playButton}>
				<Text style={styles.playIcon}>{status.playing ? "⏸" : "▶"}</Text>
			</View>
			<View style={styles.info}>
				<Text style={styles.name} numberOfLines={1}>
					{label}
				</Text>
				<View style={styles.metaRow}>
					{peaks !== null ? (
						<WaveformBars peaks={peaks} testID={`audio-waveform-${file.id}`} />
					) : (
						<Ionicons name="musical-notes-outline" size={18} color="#7aa2ff" />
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
		gap: 8,
		backgroundColor: "#1f2430",
		borderRadius: 10,
		paddingHorizontal: 10,
		paddingVertical: 8,
		marginTop: 4,
		minWidth: 200,
	},
	playButton: {
		width: 32,
		height: 32,
		borderRadius: 16,
		backgroundColor: "#2b4f8b",
		alignItems: "center",
		justifyContent: "center",
	},
	playIcon: { color: "#f4f6fb", fontSize: 13 },
	info: { flexShrink: 1, minWidth: 0, gap: 4 },
	name: { color: "#f4f6fb", fontSize: 13 },
	metaRow: { flexDirection: "row", alignItems: "center", gap: 8 },
	waveform: {
		flexDirection: "row",
		alignItems: "center",
		gap: 1.5,
		height: 22,
	},
	waveBar: { width: 2, borderRadius: 1, backgroundColor: "#7aa2ff" },
	time: { color: "#9aa5b8", fontSize: 11 },
});

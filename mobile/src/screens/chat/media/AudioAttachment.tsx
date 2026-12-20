import type { FileInfo } from "@fastchat/shared/types/api";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { useEffect, useRef } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "../../../i18n/store.ts";

interface AudioAttachmentProps {
	uri: string;
	file: FileInfo;
}

const VOICE_NAME_RE = /^voice-(\d+)s\./;

function formatSeconds(total: number): string {
	const seconds = Math.max(0, Math.floor(total));
	const minutes = Math.floor(seconds / 60);
	const rest = seconds % 60;
	return `${minutes}:${String(rest).padStart(2, "0")}`;
}

export function AudioAttachment({ uri, file }: AudioAttachmentProps) {
	const { t } = useI18n();
	const player = useAudioPlayer(uri);
	const status = useAudioPlayerStatus(player);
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
				{duration > 0 ? (
					<Text style={styles.time}>
						{status.playing || status.currentTime > 0
							? `${formatSeconds(status.currentTime)} / ${formatSeconds(duration)}`
							: formatSeconds(duration)}
					</Text>
				) : null}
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
	info: { flexShrink: 1, minWidth: 0 },
	name: { color: "#f4f6fb", fontSize: 13 },
	time: { color: "#9aa5b8", fontSize: 11 },
});

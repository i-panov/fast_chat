import { Ionicons } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "../../../i18n/store.ts";
import { useActiveAudioPlayback } from "../../../platform/audioPlayback.ts";
import { colors, fontSizes, spacing } from "../../../platform/theme.ts";

export function AudioPlaybackBar() {
	const { t } = useI18n();
	const active = useActiveAudioPlayback();
	if (active === null) return null;
	return (
		<View testID="audio-playback-bar" style={styles.bar}>
			<Pressable
				testID="audio-playback-toggle"
				style={styles.button}
				accessibilityLabel={active.playing ? t("Pause") : t("Play")}
				onPress={() => {
					if (active.playing) active.pause();
					else active.play();
				}}
			>
				<Ionicons
					name={active.playing ? "pause" : "play"}
					size={18}
					color={colors.text}
				/>
			</Pressable>
			<Text style={styles.name} numberOfLines={1}>
				{active.name}
			</Text>
			<Pressable
				testID="audio-playback-close"
				style={styles.button}
				accessibilityLabel={t("Close")}
				onPress={active.stop}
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

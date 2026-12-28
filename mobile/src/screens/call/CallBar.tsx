import { Ionicons } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { MobileCall } from "../../app/hooks/call/useMobileCall.ts";
import { useI18n } from "../../i18n/store.ts";
import { colors, fontSizes, radii, spacing } from "../../platform/theme.ts";

export function CallBar({
	call,
	onRestore,
}: {
	call: MobileCall;
	onRestore?: () => void;
}) {
	const { t } = useI18n();
	return (
		<View testID="call-bar" style={styles.callBar}>
			<View style={styles.callBarIcon}>
				<Ionicons name="call" size={16} color={colors.accent} />
			</View>
			<View style={styles.callBarInfo}>
				<Text style={styles.callBarTitle} numberOfLines={1}>
					{call.state.peerNick ?? t("call.inProgress")}
				</Text>
				<Text style={styles.callBarMeta} numberOfLines={1}>
					{t("call.inProgress")}
				</Text>
			</View>
			{onRestore !== undefined ? (
				<Pressable
					testID="call-restore"
					style={({ pressed }) => [
						styles.callBarButton,
						pressed && styles.callBarPressed,
					]}
					accessibilityRole="button"
					accessibilityLabel={t("call.return")}
					onPress={onRestore}
				>
					<Ionicons name="expand-outline" size={15} color={colors.text} />
					<Text style={styles.callBarButtonText}>{t("call.return")}</Text>
				</Pressable>
			) : null}
			<Pressable
				testID="call-bar-hangup"
				style={({ pressed }) => [
					styles.callBarButton,
					styles.callBarHangup,
					pressed && styles.callBarPressed,
				]}
				accessibilityRole="button"
				accessibilityLabel={t("call.hangup")}
				onPress={() => {
					void call.hangup();
				}}
			>
				<Ionicons
					name="call"
					size={15}
					color="#fff"
					style={styles.hangupIcon}
				/>
				<Text style={styles.callBarButtonText}>{t("call.hangup")}</Text>
			</Pressable>
		</View>
	);
}

const styles = StyleSheet.create({
	callBar: {
		flexDirection: "row",
		alignItems: "center",
		gap: spacing.sm,
		backgroundColor: colors.surfaceRaised,
		borderTopWidth: 1,
		borderTopColor: colors.border,
		paddingHorizontal: spacing.md,
		paddingVertical: spacing.sm,
	},
	callBarIcon: {
		width: 36,
		height: 36,
		borderRadius: radii.pill,
		backgroundColor: "rgba(122,162,255,0.14)",
		alignItems: "center",
		justifyContent: "center",
	},
	callBarInfo: { flex: 1, minWidth: 0 },
	callBarTitle: {
		color: colors.text,
		fontSize: fontSizes.sm,
		fontWeight: "700",
	},
	callBarMeta: { color: colors.muted, fontSize: fontSizes.xs },
	callBarButton: {
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		minHeight: 40,
		backgroundColor: colors.input,
		borderRadius: radii.pill,
		paddingHorizontal: spacing.md,
	},
	callBarPressed: { opacity: 0.75 },
	callBarHangup: { backgroundColor: colors.danger },
	callBarButtonText: {
		color: "#fff",
		fontSize: fontSizes.xs,
		fontWeight: "700",
	},
	hangupIcon: { transform: [{ rotate: "135deg" }] },
});

import { Pressable, StyleSheet, Text, View } from "react-native";
import type { MobileCall } from "../../app/hooks/call/useMobileCall.ts";
import { useI18n } from "../../i18n/store.ts";
import { colors, fontSizes, radii, spacing } from "../../platform/theme.ts";

interface IncomingCallBannerProps {
	call: MobileCall;
	onRestore?: () => void;
}

export function IncomingCallBanner({
	call,
	onRestore,
}: IncomingCallBannerProps) {
	const { t } = useI18n();
	const name = call.state.peerNick ?? "";
	return (
		<View testID="incoming-call-banner" style={styles.banner}>
			<View style={styles.avatar}>
				<Text style={styles.avatarText}>
					{name.charAt(0).toUpperCase() || "?"}
				</Text>
			</View>
			<Text style={styles.title} numberOfLines={1}>
				{t("call.incomingFrom", { nick: name })}
			</Text>
			<View style={styles.actions}>
				{onRestore !== undefined ? (
					<Pressable
						testID="incoming-restore"
						style={styles.button}
						accessibilityRole="button"
						accessibilityLabel={t("call.return")}
						onPress={onRestore}
					>
						<Text style={styles.buttonText}>{t("call.return")}</Text>
					</Pressable>
				) : null}
				<Pressable
					testID="incoming-accept"
					style={[styles.button, styles.accept]}
					accessibilityRole="button"
					accessibilityLabel={t("call.accept")}
					onPress={() => {
						void call.accept();
					}}
				>
					<Text style={styles.buttonText}>{t("call.accept")}</Text>
				</Pressable>
				<Pressable
					testID="incoming-reject"
					style={[styles.button, styles.reject]}
					accessibilityRole="button"
					accessibilityLabel={t("call.reject")}
					onPress={() => {
						void call.reject();
					}}
				>
					<Text style={styles.buttonText}>{t("call.reject")}</Text>
				</Pressable>
			</View>
		</View>
	);
}

const styles = StyleSheet.create({
	banner: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		gap: spacing.sm,
		backgroundColor: "#1f3b2a",
		borderTopWidth: 1,
		borderBottomWidth: 1,
		borderColor: "#2b5a3f",
		paddingHorizontal: spacing.md,
		paddingVertical: spacing.sm,
	},
	avatar: {
		width: 32,
		height: 32,
		borderRadius: radii.pill,
		backgroundColor: "rgba(47,158,68,0.25)",
		alignItems: "center",
		justifyContent: "center",
	},
	avatarText: { color: "#d3f9d8", fontSize: fontSizes.sm, fontWeight: "700" },
	title: {
		color: "#d3f9d8",
		fontSize: fontSizes.sm,
		fontWeight: "600",
		flex: 1,
	},
	actions: { flexDirection: "row", gap: spacing.xs },
	button: {
		backgroundColor: colors.input,
		borderRadius: radii.sm,
		paddingHorizontal: 9,
		minHeight: 34,
		alignItems: "center",
		justifyContent: "center",
	},
	accept: { backgroundColor: colors.success },
	reject: { backgroundColor: colors.danger },
	buttonText: { color: "#fff", fontSize: fontSizes.xs, fontWeight: "700" },
});

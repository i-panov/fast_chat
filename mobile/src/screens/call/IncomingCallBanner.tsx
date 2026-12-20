import { Pressable, StyleSheet, Text, View } from "react-native";
import type { MobileCall } from "../../app/hooks/call/useMobileCall.ts";
import { useI18n } from "../../i18n/store.ts";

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
			<Text style={styles.title} numberOfLines={1}>
				{t("call.incomingFrom", { nick: name })}
			</Text>
			<View style={styles.actions}>
				{onRestore !== undefined ? (
					<Pressable
						testID="incoming-restore"
						style={styles.button}
						accessibilityLabel={t("call.return")}
						onPress={onRestore}
					>
						<Text style={styles.buttonText}>{t("call.return")}</Text>
					</Pressable>
				) : null}
				<Pressable
					testID="incoming-accept"
					style={[styles.button, styles.accept]}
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
		gap: 8,
		backgroundColor: "#1f3b2a",
		borderTopWidth: 1,
		borderBottomWidth: 1,
		borderColor: "#2b5a3f",
		paddingHorizontal: 12,
		paddingVertical: 8,
	},
	title: { color: "#d3f9d8", fontSize: 13, fontWeight: "600", flexShrink: 1 },
	actions: { flexDirection: "row", gap: 6 },
	button: {
		backgroundColor: "#2c2e33",
		borderRadius: 8,
		paddingHorizontal: 8,
		paddingVertical: 6,
	},
	accept: { backgroundColor: "#2f9e44" },
	reject: { backgroundColor: "#e03131" },
	buttonText: { color: "#fff", fontSize: 11, fontWeight: "600" },
});

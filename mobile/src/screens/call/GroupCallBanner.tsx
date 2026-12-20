import { Ionicons } from "@expo/vector-icons";
import { callErrorKey } from "@fastchat/shared/calls/callUi";
import type { GroupCall } from "@fastchat/shared/types/api";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { MobileGroupCall } from "../../app/hooks/call/useMobileGroupCall.ts";
import { useI18n } from "../../i18n/store.ts";

interface GroupCallBannerProps {
	state: MobileGroupCall;
	activeCall: GroupCall | undefined;
	supported?: boolean;
	enabled?: boolean;
	configReady?: boolean;
	onRestore?: () => void;
	onJoin?: () => void;
}

// GroupCallBanner sits above the composer while a group call is running or
// this device is in it. It never renders in the full-screen call screen.
export function GroupCallBanner({
	state,
	activeCall,
	supported = true,
	enabled = true,
	configReady = true,
	onRestore,
	onJoin,
}: GroupCallBannerProps) {
	const { t } = useI18n();

	if (!supported) {
		return (
			<View style={[styles.banner, styles.errorBanner]}>
				<Text style={styles.errorText}>{t("call.error.e2eeUnsupported")}</Text>
			</View>
		);
	}

	if (!configReady) return null;

	if (!enabled) {
		return (
			<View style={[styles.banner, styles.errorBanner]}>
				<Text style={styles.errorText}>{t("call.error.livekitDown")}</Text>
			</View>
		);
	}

	const inCall = state.phase === "active" || state.phase === "joining";
	const call = state.call ?? activeCall;

	if (state.phase === "error") {
		return (
			<View style={[styles.banner, styles.errorBanner]}>
				<Text style={styles.errorText}>{t(callErrorKey(state.error))}</Text>
			</View>
		);
	}

	if (state.phase === "moved") {
		return (
			<View style={[styles.banner, styles.warnBanner]}>
				<Text style={styles.warnText}>{t("call.moved")}</Text>
			</View>
		);
	}

	if (call === undefined) return null;

	const participants = inCall
		? Math.max(state.participants.length, call.participantCount)
		: call.participantCount;

	return (
		<View style={styles.banner}>
			<View style={styles.info}>
				<Ionicons name="call" size={16} color="#7aa2ff" />
				<Text style={styles.title} numberOfLines={1}>
					{t("call.inProgress")}
				</Text>
				<Text style={styles.count}>
					{t("call.participants", { count: participants })}
				</Text>
			</View>
			<View style={styles.actions}>
				{inCall && onRestore !== undefined ? (
					<Pressable
						testID="group-call-restore"
						style={styles.smallButton}
						accessibilityLabel={t("call.return")}
						onPress={onRestore}
					>
						<Ionicons name="expand-outline" size={16} color="#7aa2ff" />
					</Pressable>
				) : null}
				<Pressable
					testID={inCall ? "group-call-leave" : "group-call-join"}
					style={[
						styles.actionButton,
						inCall ? styles.leaveButton : styles.joinButton,
					]}
					disabled={state.phase === "joining"}
					accessibilityLabel={inCall ? t("call.leave") : t("call.join")}
					onPress={() => {
						if (inCall) {
							void state.leave();
						} else if (onJoin !== undefined) {
							onJoin();
						} else {
							void state.join();
						}
					}}
				>
					<Ionicons
						name={inCall ? "call" : "call-outline"}
						size={16}
						color="#fff"
					/>
					<Text style={styles.actionText}>
						{inCall ? t("call.leave") : t("call.join")}
					</Text>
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
		paddingHorizontal: 12,
		paddingVertical: 8,
		borderTopWidth: 1,
		borderTopColor: "#2c2e33",
		backgroundColor: "#1f2430",
	},
	errorBanner: { backgroundColor: "#3b1d1d" },
	warnBanner: { backgroundColor: "#3b321d" },
	errorText: { color: "#ff8a8a", fontSize: 12 },
	warnText: { color: "#f3b562", fontSize: 12 },
	info: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
	title: { color: "#f1f3f5", fontSize: 13, fontWeight: "600" },
	count: { color: "#9aa5b8", fontSize: 12 },
	actions: { flexDirection: "row", alignItems: "center", gap: 6 },
	smallButton: {
		width: 32,
		height: 32,
		borderRadius: 16,
		backgroundColor: "#2c2e33",
		alignItems: "center",
		justifyContent: "center",
	},
	actionButton: {
		flexDirection: "row",
		alignItems: "center",
		gap: 4,
		borderRadius: 16,
		paddingHorizontal: 10,
		paddingVertical: 7,
	},
	joinButton: { backgroundColor: "#2f9e44" },
	leaveButton: { backgroundColor: "#e03131" },
	actionText: { color: "#fff", fontSize: 12, fontWeight: "600" },
});

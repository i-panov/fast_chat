import type { GroupCall } from "@fastchat/shared/types/api";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "../../../i18n/store.ts";
import { colors, fontSizes, radii, spacing } from "../../../platform/theme.ts";

function formatDuration(
	startedAt: string,
	endedAt: string | undefined,
): string {
	const start = Date.parse(startedAt);
	const end = endedAt === undefined ? Date.now() : Date.parse(endedAt);
	if (!Number.isFinite(start) || !Number.isFinite(end)) return "0:00";
	const seconds = Math.max(0, Math.floor((end - start) / 1000));
	const minutes = Math.floor(seconds / 60);
	return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

export function GroupCallCard({
	call,
	starterNick,
	canJoin = true,
	onJoin,
}: {
	call: GroupCall;
	starterNick: string;
	canJoin?: boolean;
	onJoin?: () => void;
}) {
	const { t } = useI18n();
	const active = call.status === "active";
	return (
		<View testID="group-call-card" style={styles.card}>
			<View style={styles.info}>
				<Text style={styles.title}>
					{active
						? t("call.groupStarted", { nick: starterNick })
						: t("call.groupEnded")}
				</Text>
				<Text style={styles.meta}>
					{active
						? t("call.participants", { count: call.participantCount })
						: `${t("call.duration", {
								duration: formatDuration(call.startedAt, call.endedAt),
							})} · ${t("call.groupPeak", {
								count: call.peakParticipants,
							})}`}
				</Text>
			</View>
			{active ? (
				<Pressable
					testID="group-call-card-join"
					style={[styles.button, !canJoin ? styles.disabled : null]}
					disabled={!canJoin}
					onPress={onJoin}
				>
					<Text style={styles.buttonText}>{t("call.join")}</Text>
				</Pressable>
			) : null}
		</View>
	);
}

const styles = StyleSheet.create({
	card: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		gap: spacing.sm,
		maxWidth: 420,
		backgroundColor: colors.surfaceRaised,
		borderRadius: radii.md,
		borderWidth: 1,
		borderColor: colors.border,
		padding: spacing.sm,
	},
	info: { flex: 1, minWidth: 0, gap: 2 },
	title: { color: colors.text, fontSize: fontSizes.sm, fontWeight: "600" },
	meta: { color: colors.muted, fontSize: fontSizes.xs },
	button: {
		backgroundColor: colors.accentStrong,
		borderRadius: radii.sm,
		paddingHorizontal: spacing.md,
		paddingVertical: spacing.sm,
	},
	disabled: { opacity: 0.45 },
	buttonText: { color: colors.text, fontSize: fontSizes.xs, fontWeight: "700" },
});

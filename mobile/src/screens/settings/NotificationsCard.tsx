import { Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "../../i18n/store.ts";
import type { UnifiedPushDiagnostics } from "../../platform/push.ts";
import { colors, fontSizes, radii, spacing } from "../../platform/theme.ts";
import {
	distributorOf,
	NO_DISTRIBUTOR_KEY,
	type PushServerStatus,
	REQUEST_FAILED_KEY,
	usePushNotificationsCard,
} from "./usePushNotificationsCard.ts";

type Translate = (key: string) => string;

interface DiagnosticRow {
	text: string;
	error?: boolean;
}

function diagnosticRows(
	diagnostics: UnifiedPushDiagnostics | null,
	distributor: string | null,
	serverStatus: PushServerStatus,
	serverError: string | null,
	t: Translate,
): DiagnosticRow[] {
	if (diagnostics === null) return [];
	const rows: DiagnosticRow[] = [
		{ text: `${t("Notification permission")}: ${diagnostics.permission}` },
		{ text: `${t("Distributor")}: ${distributor ?? t(NO_DISTRIBUTOR_KEY)}` },
		{
			text: `${t("Topic")}: ${diagnostics.storedEndpoint ?? t("Not connected")}`,
		},
	];
	if (diagnostics.storedEndpoint !== null) {
		if (serverStatus === "checking") {
			rows.push({ text: `${t("Server")}: ${t("Checking...")}` });
		} else if (serverStatus === "error") {
			rows.push({
				text: `${t("Server")}: ${serverError ?? t(REQUEST_FAILED_KEY)}`,
				error: true,
			});
		} else if (serverStatus === "synced") {
			rows.push({ text: `${t("Server")}: ${t("Subscription confirmed")}` });
			rows.push({ text: `${t("Push notifications")}: ${t("connected")}` });
		}
	}
	return rows;
}

function CardButton({
	testID,
	label,
	disabled,
	onPress,
}: {
	testID: string;
	label: string;
	disabled: boolean;
	onPress: () => void;
}) {
	return (
		<Pressable
			testID={testID}
			style={({ pressed }) => [
				styles.secondaryButton,
				disabled ? styles.buttonDisabled : null,
				pressed && !disabled ? styles.buttonPressed : null,
			]}
			disabled={disabled}
			onPress={onPress}
		>
			<Text style={styles.secondaryButtonText}>{label}</Text>
		</Pressable>
	);
}

export function NotificationsCard({ token }: { token?: string }) {
	const { t } = useI18n();
	const card = usePushNotificationsCard(token);
	const distributor = distributorOf(card.diagnostics);
	const rows = diagnosticRows(
		card.diagnostics,
		distributor,
		card.serverStatus,
		card.serverError,
		t,
	);
	const connected = card.hasEndpoint && card.serverStatus === "synced";
	const showConnect =
		card.permissionGranted &&
		card.hasDistributor &&
		(!card.hasEndpoint || card.serverStatus !== "synced");

	return (
		<View style={styles.card}>
			<Text style={styles.cardTitle}>{t("Notifications")}</Text>
			{rows.map((row) => (
				<Text
					key={row.text}
					style={row.error === true ? styles.metaError : styles.meta}
				>
					{row.text}
				</Text>
			))}
			{card.busy ? <Text style={styles.hint}>{t("Checking...")}</Text> : null}
			{card.diagnostics?.available === true && !card.hasDistributor ? (
				<>
					<Text style={styles.hint}>
						{t("Install ntfy to receive push notifications")}
					</Text>
					<CardButton
						testID="notifications-install"
						label={t("Install ntfy")}
						disabled={card.busy}
						onPress={card.installNtfy}
					/>
				</>
			) : null}
			{card.diagnostics?.available === true &&
			card.hasDistributor &&
			!card.hasEndpoint ? (
				<>
					<Text style={styles.hint}>
						{card.distributorIsNtfy
							? t("Open ntfy once to activate push notifications")
							: t("Open the distributor once to activate push notifications")}
					</Text>
					<CardButton
						testID="notifications-open-distributor"
						label={
							card.distributorIsNtfy ? t("Open ntfy") : t("Open distributor")
						}
						disabled={card.busy}
						onPress={card.openDistributor}
					/>
				</>
			) : null}
			{!card.permissionGranted ? (
				<CardButton
					testID="notifications-allow"
					label={t("Allow notifications")}
					disabled={card.busy}
					onPress={card.allowNotifications}
				/>
			) : null}
			{showConnect ? (
				<CardButton
					testID="notifications-connect"
					label={card.serverStatus === "error" ? t("Retry") : t("Connect")}
					disabled={card.busy}
					onPress={card.connect}
				/>
			) : null}
			{connected ? (
				<CardButton
					testID="notifications-test"
					label={t("Send test notification")}
					disabled={card.busy}
					onPress={card.sendTest}
				/>
			) : null}
			{card.hasEndpoint ? (
				<CardButton
					testID="notifications-disconnect"
					label={t("Disconnect")}
					disabled={card.busy}
					onPress={card.disconnect}
				/>
			) : null}
			<CardButton
				testID="notifications-refresh"
				label={t("Refresh")}
				disabled={card.busy}
				onPress={card.refresh}
			/>
			{card.notice !== null ? (
				<Text
					style={
						card.notice.kind === "error" ? styles.errorNotice : styles.notice
					}
				>
					{card.notice.text}
				</Text>
			) : null}
		</View>
	);
}

const styles = StyleSheet.create({
	card: {
		marginHorizontal: spacing.lg,
		marginTop: spacing.lg,
		backgroundColor: colors.surface,
		borderRadius: radii.lg,
		borderWidth: 1,
		borderColor: colors.borderSoft,
		padding: spacing.lg,
		gap: spacing.sm,
	},
	cardTitle: {
		color: colors.text,
		fontSize: fontSizes.lg,
		fontWeight: "700",
	},
	meta: { color: colors.muted, fontSize: fontSizes.sm },
	metaError: { color: colors.dangerSoft, fontSize: fontSizes.sm },
	hint: { color: colors.muted, fontSize: fontSizes.sm },
	secondaryButton: {
		backgroundColor: colors.surfaceRaised,
		borderRadius: radii.md,
		paddingVertical: spacing.md - 1,
		alignItems: "center",
	},
	buttonPressed: { backgroundColor: colors.border },
	buttonDisabled: { opacity: 0.5 },
	secondaryButtonText: {
		color: colors.text,
		fontSize: fontSizes.sm,
		fontWeight: "600",
	},
	notice: { color: colors.success, fontSize: fontSizes.sm },
	errorNotice: { color: colors.dangerSoft, fontSize: fontSizes.sm },
});

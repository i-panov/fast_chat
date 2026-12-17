import { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "../../i18n/store.ts";
import { presentLocalNotification } from "../../platform/localNotifications.ts";
import {
	createUnifiedPushPort,
	getUnifiedPushDiagnostics,
	refreshPushPermission,
} from "../../platform/push.ts";

const REQUEST_FAILED_KEY = "Request failed";

export function NotificationsCard() {
	const { t } = useI18n();
	const [rows, setRows] = useState<string[]>([]);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);

	const refresh = useCallback(async (): Promise<void> => {
		setBusy(true);
		try {
			const diagnostics = await getUnifiedPushDiagnostics();
			const lines: string[] = [
				`${t("Notifications")}: ${diagnostics.permission}`,
				`${t("Distributor")}: ${diagnostics.savedDistributor ?? diagnostics.distributors[0] ?? t("No distributor installed")}`,
			];
			if (diagnostics.storedEndpoint !== null) {
				lines.push(diagnostics.storedEndpoint);
			}
			setRows(lines);
		} finally {
			setBusy(false);
		}
	}, [t]);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	async function allowAndTest(): Promise<void> {
		setBusy(true);
		setNotice(null);
		try {
			const port = createUnifiedPushPort();
			const permission = await port.requestPermission();
			if (permission !== "granted") {
				setNotice(t(REQUEST_FAILED_KEY));
				return;
			}
			const id = await presentLocalNotification({
				title: t("Notifications"),
				body: t("Notifications are working"),
			});
			setNotice(
				id === null ? t(REQUEST_FAILED_KEY) : t("Test notification sent"),
			);
			await refresh();
		} catch {
			setNotice(t(REQUEST_FAILED_KEY));
		} finally {
			setBusy(false);
		}
	}

	return (
		<View style={styles.card}>
			<Text style={styles.cardTitle}>{t("Notifications")}</Text>
			{rows.map((row) => (
				<Text key={row} style={styles.meta}>
					{row}
				</Text>
			))}
			<Pressable
				testID="notifications-allow"
				style={styles.secondaryButton}
				disabled={busy}
				onPress={() => {
					void allowAndTest();
				}}
			>
				<Text style={styles.secondaryButtonText}>
					{t("Allow notifications")}
				</Text>
			</Pressable>
			<Pressable
				testID="notifications-refresh"
				style={styles.secondaryButton}
				disabled={busy}
				onPress={() => {
					void refreshPushPermission().then(() => refresh());
				}}
			>
				<Text style={styles.secondaryButtonText}>{t("Refresh")}</Text>
			</Pressable>
			{notice !== null ? <Text style={styles.notice}>{notice}</Text> : null}
		</View>
	);
}

const styles = StyleSheet.create({
	card: {
		marginHorizontal: 12,
		backgroundColor: "#1a1d24",
		borderRadius: 14,
		padding: 16,
		gap: 10,
	},
	cardTitle: { color: "#f4f6fb", fontSize: 16, fontWeight: "700" },
	meta: { color: "#8f98ab", fontSize: 12 },
	secondaryButton: {
		backgroundColor: "#1f2430",
		borderRadius: 10,
		paddingVertical: 11,
		alignItems: "center",
	},
	secondaryButtonText: { color: "#cdd5e4", fontSize: 14, fontWeight: "600" },
	notice: { color: "#8fd19e", fontSize: 13 },
});

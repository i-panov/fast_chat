import { subscribePush, unsubscribePush } from "@fastchat/shared/api/misc";
import { parsePushSubscription } from "@fastchat/shared/notifications/pushSetup";
import { useCallback, useEffect, useState } from "react";
import {
	AppState,
	Linking,
	Pressable,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useI18n } from "../../i18n/store.ts";
import { presentLocalNotification } from "../../platform/localNotifications.ts";
import {
	createUnifiedPushPort,
	getUnifiedPushDiagnostics,
	openUnifiedPushDistributor,
	refreshPushPermission,
	subscribeUnifiedPushEndpointEvents,
	type UnifiedPushDiagnostics,
} from "../../platform/push.ts";

const REQUEST_FAILED_KEY = "Request failed";
const NO_DISTRIBUTOR_KEY = "No distributor installed";
const DISTRIBUTOR_INSTALL_URL = "https://f-droid.org/packages/io.heckel.ntfy/";

function CardButton({
	testID,
	label,
	busy,
	onPress,
}: {
	testID: string;
	label: string;
	busy: boolean;
	onPress: () => void;
}) {
	return (
		<Pressable
			testID={testID}
			style={styles.secondaryButton}
			disabled={busy}
			onPress={onPress}
		>
			<Text style={styles.secondaryButtonText}>{label}</Text>
		</Pressable>
	);
}

function diagnosticRows(
	diagnostics: UnifiedPushDiagnostics | null,
	distributor: string | null,
	t: (key: string) => string,
): string[] {
	if (diagnostics === null) return [];
	const rows = [
		`${t("Notification permission")}: ${diagnostics.permission}`,
		`${t("Distributor")}: ${distributor ?? t(NO_DISTRIBUTOR_KEY)}`,
		`${t("Topic")}: ${diagnostics.storedEndpoint ?? t("Not connected")}`,
	];
	if (diagnostics.storedEndpoint !== null) {
		rows.push(`${t("Push notifications")}: ${t("connected")}`);
	}
	return rows;
}

export function NotificationsCard({ token }: { token?: string }) {
	const { t } = useI18n();
	const [diagnostics, setDiagnostics] = useState<UnifiedPushDiagnostics | null>(
		null,
	);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);

	const refresh = useCallback(async (): Promise<void> => {
		setBusy(true);
		try {
			setDiagnostics(await getUnifiedPushDiagnostics());
		} finally {
			setBusy(false);
		}
	}, []);

	useEffect(() => {
		void refresh();
		// The endpoint can arrive after the user returns from the ntfy app;
		// refresh automatically so the card does not stay on "Not connected".
		const unsubscribeEndpoint = subscribeUnifiedPushEndpointEvents(() => {
			void refresh();
		});
		const appStateSubscription = AppState.addEventListener("change", (next) => {
			if (next === "active") void refresh();
		});
		return () => {
			unsubscribeEndpoint();
			appStateSubscription.remove();
		};
	}, [refresh]);

	const distributor =
		diagnostics?.savedDistributor ??
		diagnostics?.ackDistributor ??
		diagnostics?.storedDistributor ??
		diagnostics?.distributors[0] ??
		null;
	const rows = diagnosticRows(diagnostics, distributor, t);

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
			const current = await getUnifiedPushDiagnostics();
			if (current.distributors.length === 0) {
				setDiagnostics(current);
				setNotice(t(NO_DISTRIBUTOR_KEY));
				return;
			}
			const subscribed = await port.subscribe(new Uint8Array(0));
			const parsed = parsePushSubscription(subscribed, {
				requireKeys: false,
			});
			if (parsed === null) {
				setNotice(t(REQUEST_FAILED_KEY));
				return;
			}
			if (token !== undefined && token !== "") {
				await subscribePush(token, parsed.endpoint, parsed.p256dh, parsed.auth);
			}
			setDiagnostics(await getUnifiedPushDiagnostics());
			const id = await presentLocalNotification({
				title: t("Notifications"),
				body: t("Notifications are working"),
			});
			setNotice(
				id === null
					? t("Push notifications connected")
					: t("Test notification sent"),
			);
		} catch (err) {
			const message = err instanceof Error ? err.message : "";
			if (message.includes("NO_DISTRIBUTOR")) {
				setNotice(t(NO_DISTRIBUTOR_KEY));
			} else if (message.includes("endpoint not yet available")) {
				setNotice(
					distributorIsNtfy
						? t("Open ntfy and try again")
						: t("Open the distributor and try again"),
				);
			} else {
				setNotice(t(REQUEST_FAILED_KEY));
			}
		} finally {
			await refresh();
		}
	}

	async function disconnect(): Promise<void> {
		setBusy(true);
		setNotice(null);
		try {
			const endpoint = diagnostics?.storedEndpoint ?? null;
			if (token !== undefined && token !== "" && endpoint !== null) {
				await unsubscribePush(token, endpoint).catch(() => undefined);
			}
			await createUnifiedPushPort().unsubscribe();
			setNotice(t("Disconnected"));
		} catch {
			setNotice(t(REQUEST_FAILED_KEY));
		} finally {
			await refresh();
		}
	}

	const hasDistributor = (diagnostics?.distributors.length ?? 0) > 0;
	const hasEndpoint = diagnostics?.storedEndpoint != null;
	const distributorIsNtfy = distributor === "io.heckel.ntfy";

	return (
		<View style={styles.card}>
			<Text style={styles.cardTitle}>{t("Notifications")}</Text>
			{rows.map((row) => (
				<Text key={row} style={styles.meta}>
					{row}
				</Text>
			))}
			{diagnostics?.available === true && !hasDistributor ? (
				<>
					<Text style={styles.hint}>
						{t("Install ntfy to receive push notifications")}
					</Text>
					<CardButton
						testID="notifications-install"
						label={t("Install ntfy")}
						busy={busy}
						onPress={() => {
							void Linking.openURL(DISTRIBUTOR_INSTALL_URL).catch(() => {
								setNotice(t(REQUEST_FAILED_KEY));
							});
						}}
					/>
				</>
			) : null}
			{diagnostics?.available === true && hasDistributor && !hasEndpoint ? (
				<>
					<Text style={styles.hint}>
						{distributorIsNtfy
							? t("Open ntfy once to activate push notifications")
							: t("Open the distributor once to activate push notifications")}
					</Text>
					<CardButton
						testID="notifications-open-distributor"
						label={distributorIsNtfy ? t("Open ntfy") : t("Open distributor")}
						busy={busy}
						onPress={() => {
							void openUnifiedPushDistributor(distributor).catch(() => {
								setNotice(t(REQUEST_FAILED_KEY));
							});
						}}
					/>
				</>
			) : null}
			<CardButton
				testID="notifications-allow"
				label={t("Allow notifications")}
				busy={busy}
				onPress={() => {
					void allowAndTest();
				}}
			/>
			{hasEndpoint ? (
				<CardButton
					testID="notifications-disconnect"
					label={t("Disconnect")}
					busy={busy}
					onPress={() => {
						void disconnect();
					}}
				/>
			) : null}
			<CardButton
				testID="notifications-refresh"
				label={t("Refresh")}
				busy={busy}
				onPress={() => {
					void refreshPushPermission().then(() => refresh());
				}}
			/>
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
	hint: { color: "#8f98ab", fontSize: 13 },
	secondaryButton: {
		backgroundColor: "#1f2430",
		borderRadius: 10,
		paddingVertical: 11,
		alignItems: "center",
	},
	secondaryButtonText: { color: "#cdd5e4", fontSize: 14, fontWeight: "600" },
	notice: { color: "#8fd19e", fontSize: 13 },
});

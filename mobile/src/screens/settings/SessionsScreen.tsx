import {
	ApiError,
	getSessions,
	logoutAllSessions,
	revokeDeviceSession,
} from "@fastchat/shared/api";
import type { SessionInfo } from "@fastchat/shared/types/api";
import { formatTime } from "@fastchat/shared/utils/chat";
import { useCallback, useEffect, useState } from "react";
import {
	ActivityIndicator,
	Alert,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	View,
} from "react-native";
import type { MobileSessionController } from "../../app/MobileSession.ts";
import { useI18n } from "../../i18n/store.ts";
import { SettingsHeader } from "./components/SettingsList.tsx";

interface SessionsScreenProps {
	session: MobileSessionController;
	token: string;
	onBack: () => void;
}

const LOGOUT_ALL_LABEL = "Log out all sessions";

export function SessionsScreen({
	session,
	token,
	onBack,
}: SessionsScreenProps) {
	const { t } = useI18n();
	const [sessions, setSessions] = useState<SessionInfo[]>([]);
	const [loading, setLoading] = useState(true);
	const [revoking, setRevoking] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const response = await getSessions(token);
			setSessions(response.sessions);
		} catch (err) {
			setError(
				err instanceof Error ? err.message : t("Could not load sessions"),
			);
		} finally {
			setLoading(false);
		}
	}, [t, token]);

	useEffect(() => {
		void load();
	}, [load]);

	async function revoke(sessionId: string): Promise<void> {
		if (revoking !== null) return;
		setRevoking(sessionId);
		setError(null);
		try {
			await revokeDeviceSession(token, sessionId);
			setSessions((current) => current.filter((item) => item.id !== sessionId));
		} catch (err) {
			if (err instanceof ApiError && err.status === 404) {
				setSessions((current) =>
					current.filter((item) => item.id !== sessionId),
				);
			} else {
				setError(err instanceof Error ? err.message : t("Revoke failed"));
			}
		} finally {
			setRevoking(null);
		}
	}

	async function logoutAll(): Promise<void> {
		if (revoking !== null) return;
		setRevoking("all");
		setError(null);
		try {
			await logoutAllSessions(token);
			await session.logoutAll();
		} catch (err) {
			setError(err instanceof Error ? err.message : t("Logout failed"));
		} finally {
			setRevoking(null);
		}
	}

	return (
		<ScrollView style={styles.root} contentContainerStyle={styles.content}>
			<SettingsHeader title={t("Devices & sessions")} onBack={onBack} />
			{loading ? (
				<ActivityIndicator style={styles.loader} color="#7aa2ff" />
			) : null}
			{error !== null ? <Text style={styles.error}>{error}</Text> : null}
			{sessions.map((item) => (
				<View key={item.id} style={styles.card}>
					<View style={styles.rowTop}>
						<Text style={styles.name} numberOfLines={1}>
							{item.deviceName || item.deviceId}
						</Text>
						{item.current ? (
							<Text style={styles.badge}>{t("This device")}</Text>
						) : null}
					</View>
					<Text style={styles.meta}>
						{t("Last seen: {{when}}", { when: formatTime(item.lastSeenAt) })}
					</Text>
					<Text style={styles.meta}>
						{t("Created: {{when}}", { when: formatTime(item.createdAt) })}
					</Text>
					{!item.current ? (
						<Pressable
							style={styles.smallButton}
							disabled={revoking !== null}
							onPress={() => {
								Alert.alert(
									t("End this session?"),
									t("The device will be signed out immediately."),
									[
										{ text: t("Cancel"), style: "cancel" },
										{
											text: t("End session"),
											style: "destructive",
											onPress: () => {
												void revoke(item.id);
											},
										},
									],
								);
							}}
						>
							<Text style={styles.removeText}>
								{revoking === item.id ? t("Revoking…") : t("End session")}
							</Text>
						</Pressable>
					) : null}
				</View>
			))}
			<View style={styles.card}>
				<Pressable
					style={styles.dangerButton}
					disabled={revoking !== null}
					onPress={() => {
						Alert.alert(t(LOGOUT_ALL_LABEL), t("sessions.logoutAllConfirm"), [
							{ text: t("Cancel"), style: "cancel" },
							{
								text: t(LOGOUT_ALL_LABEL),
								style: "destructive",
								onPress: () => {
									void logoutAll();
								},
							},
						]);
					}}
				>
					<Text style={styles.dangerButtonText}>
						{revoking === "all" ? t("Logging out…") : t(LOGOUT_ALL_LABEL)}
					</Text>
				</Pressable>
				<Pressable style={styles.secondaryButton} onPress={() => void load()}>
					<Text style={styles.secondaryButtonText}>{t("Refresh")}</Text>
				</Pressable>
			</View>
		</ScrollView>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: "#0f1115" },
	content: { paddingBottom: 30, gap: 10 },
	loader: { marginTop: 20 },
	error: { color: "#ff8a8a", fontSize: 13, paddingHorizontal: 16 },
	card: {
		marginHorizontal: 12,
		backgroundColor: "#1a1d24",
		borderRadius: 12,
		padding: 14,
		gap: 4,
	},
	rowTop: { flexDirection: "row", alignItems: "center", gap: 8 },
	name: { color: "#f4f6fb", fontSize: 15, fontWeight: "600", flex: 1 },
	badge: { color: "#8fd19e", fontSize: 12, fontWeight: "600" },
	meta: { color: "#8f98ab", fontSize: 12 },
	smallButton: { alignSelf: "flex-start", paddingVertical: 6 },
	removeText: { color: "#ff8a8a", fontSize: 13, fontWeight: "600" },
	secondaryButton: {
		backgroundColor: "#1f2430",
		borderRadius: 10,
		paddingVertical: 10,
		alignItems: "center",
	},
	secondaryButtonText: { color: "#cdd5e4", fontSize: 14, fontWeight: "600" },
	dangerButton: {
		borderRadius: 10,
		paddingVertical: 10,
		alignItems: "center",
		borderWidth: 1,
		borderColor: "#6b2b2b",
	},
	dangerButtonText: { color: "#ff8a8a", fontSize: 14, fontWeight: "600" },
});

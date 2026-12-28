import { E2EBackupError } from "@fastchat/shared/e2ee/backup";
import {
	checkIdentityForDiscard,
	discardRecoveryAndGenerate,
	ensureAccountKeys,
	getServerBackupState,
	hasLocalLock,
	restoreKeyPairFromBackup,
	StaleKeyStateError,
	verifyBackupPassword,
} from "@fastchat/shared/e2ee/keys";
import { clearLocalLockAndKeys } from "@fastchat/shared/e2ee/localLock";
import { scheduleSync } from "@fastchat/shared/sync/syncEngine";
import { useEffect, useState } from "react";
import {
	ActivityIndicator,
	Alert,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { translate, useI18n } from "../../i18n/store.ts";
import { KeyboardScreen } from "../common/KeyboardScreen.tsx";

interface RecoveryScreenProps {
	token: string;
	onBack: () => void;
	onDone: () => void;
	backLabel?: string;
}

function errorMessage(error: unknown): string {
	if (error instanceof E2EBackupError)
		return translate("Wrong backup password");
	if (error instanceof StaleKeyStateError) {
		return translate("Server key state changed; recover the current backup");
	}
	if (error instanceof Error) return error.message;
	return translate("Recovery failed");
}

export function RecoveryScreen({
	token,
	onBack,
	onDone,
	backLabel,
}: RecoveryScreenProps) {
	const { t } = useI18n();
	const [backupState, setBackupState] = useState<string>("loading");
	const [password, setPassword] = useState("");
	const [busy, setBusy] = useState<"restore" | "fresh" | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let alive = true;
		void getServerBackupState(token)
			.then((state) => {
				if (alive) setBackupState(state);
			})
			.catch(() => {
				if (alive) setBackupState("unknown");
			});
		return () => {
			alive = false;
		};
	}, [token]);

	async function finishRestore(clearLock: boolean): Promise<void> {
		setBusy("restore");
		setError(null);
		try {
			if (clearLock) {
				await clearLocalLockAndKeys();
			}
			await restoreKeyPairFromBackup(token, password);
			await ensureAccountKeys(token);
			scheduleSync();
			setPassword("");
			onDone();
		} catch (err) {
			setError(errorMessage(err));
		} finally {
			setBusy(null);
		}
	}

	async function restore(): Promise<void> {
		if (busy !== null || password === "") return;
		setBusy("restore");
		setError(null);
		try {
			await verifyBackupPassword(token, password);
			if (await hasLocalLock()) {
				setBusy(null);
				Alert.alert(t("Local PIN lock"), t("backup.recoveryRemovesLock"), [
					{ text: t("Cancel"), style: "cancel" },
					{
						text: t("Restore from backup"),
						style: "destructive",
						onPress: () => {
							void finishRestore(true);
						},
					},
				]);
				return;
			}
			await finishRestore(false);
		} catch (err) {
			setError(errorMessage(err));
			setBusy(null);
		}
	}

	async function startFresh(): Promise<void> {
		if (busy !== null) return;
		const [identityCheck, locked] = await Promise.all([
			checkIdentityForDiscard(token).catch(() => "unknown" as const),
			hasLocalLock().catch(() => false),
		]);
		const warning =
			identityCheck !== "ok"
				? t("backup.recoveryDeclineIdentity")
				: locked
					? t("backup.recoveryDeclineLock")
					: t("backup.recoveryDeclineConfirm");
		Alert.alert(t("Start fresh?"), warning, [
			{ text: t("Cancel"), style: "cancel" },
			{
				text: t("Start fresh"),
				style: "destructive",
				onPress: () => {
					void (async () => {
						setBusy("fresh");
						setError(null);
						try {
							// Shared publishes the replacement key before removing the
							// old server backup, so a failure keeps the old backup.
							await discardRecoveryAndGenerate(token, {
								resetLocalLock: true,
								allowIdentityRollback: identityCheck !== "ok",
							});
							await ensureAccountKeys(token);
							scheduleSync();
							onDone();
						} catch (err) {
							setError(errorMessage(err));
						} finally {
							setBusy(null);
						}
					})();
				},
			},
		]);
	}

	const hasBackup = backupState === "backup" || backupState === "local-stale";

	return (
		<KeyboardScreen>
			<ScrollView
				style={styles.root}
				contentContainerStyle={styles.content}
				keyboardShouldPersistTaps="handled"
			>
				<View style={styles.card}>
					<Text style={styles.title}>{t("Recover encryption keys")}</Text>
					<Text style={styles.hint}>
						{backupState === "loading"
							? t("Checking server backup…")
							: hasBackup
								? t(
										"Enter your server backup password to restore the master key.",
									)
								: t(
										"No usable backup found. You can start fresh with a new key.",
									)}
					</Text>
					<TextInput
						style={styles.input}
						placeholder={t("Backup password")}
						placeholderTextColor="#6b7280"
						secureTextEntry
						autoCapitalize="none"
						value={password}
						onChangeText={setPassword}
						editable={busy === null}
					/>
					<Pressable
						testID="recovery-restore"
						style={styles.primaryButton}
						disabled={busy !== null || password === "" || !hasBackup}
						onPress={() => {
							void restore();
						}}
					>
						{busy === "restore" ? (
							<ActivityIndicator color="#fff" />
						) : (
							<Text style={styles.primaryButtonText}>
								{t("Restore from backup")}
							</Text>
						)}
					</Pressable>
					<Pressable
						testID="recovery-fresh"
						style={styles.dangerButton}
						disabled={busy !== null}
						onPress={() => {
							void startFresh();
						}}
					>
						<Text style={styles.dangerButtonText}>
							{busy === "fresh" ? t("Starting fresh…") : t("Start fresh")}
						</Text>
					</Pressable>
					<Pressable
						testID="recovery-back"
						disabled={busy !== null}
						onPress={onBack}
					>
						<Text style={styles.link}>{backLabel ?? t("Back")}</Text>
					</Pressable>
					{error !== null ? <Text style={styles.error}>{error}</Text> : null}
				</View>
			</ScrollView>
		</KeyboardScreen>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: "#0f1115" },
	content: { flexGrow: 1, justifyContent: "center", padding: 20 },
	card: {
		backgroundColor: "#1a1d24",
		borderRadius: 16,
		padding: 22,
		gap: 12,
	},
	title: { color: "#f4f6fb", fontSize: 22, fontWeight: "700" },
	hint: { color: "#aeb6c8", fontSize: 13 },
	input: {
		backgroundColor: "#11141a",
		color: "#f4f6fb",
		borderRadius: 10,
		paddingHorizontal: 14,
		paddingVertical: 12,
		fontSize: 16,
	},
	primaryButton: {
		backgroundColor: "#3b82f6",
		borderRadius: 10,
		paddingVertical: 13,
		alignItems: "center",
	},
	primaryButtonText: { color: "#fff", fontSize: 15, fontWeight: "600" },
	dangerButton: {
		borderRadius: 10,
		paddingVertical: 12,
		alignItems: "center",
		borderWidth: 1,
		borderColor: "#6b2b2b",
	},
	dangerButtonText: { color: "#ff8a8a", fontSize: 15, fontWeight: "600" },
	link: { color: "#7aa2ff", textAlign: "center", paddingVertical: 6 },
	error: { color: "#ff8a8a", fontSize: 13, textAlign: "center" },
});

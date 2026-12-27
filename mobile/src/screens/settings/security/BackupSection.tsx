import { E2EBackupError } from "@fastchat/shared/e2ee/backup";
import {
	type BackupState,
	clearServerKeyBackup,
	getServerBackupState,
	notifyServerBackupChanged,
	uploadKeyBackup,
} from "@fastchat/shared/e2ee/keys";
import { useCallback, useEffect, useState } from "react";
import {
	ActivityIndicator,
	Alert,
	Pressable,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { translate, useI18n } from "../../../i18n/store.ts";

function stateLabel(state: BackupState | "loading"): string {
	switch (state) {
		case "loading":
			return translate("Checking backup…");
		case "backup":
			return translate("Key backup is enabled.");
		case "none":
		case "unknown":
			return translate("No usable key backup on the server.");
		case "legacy":
			return translate("Existing backup format is not compatible.");
		case "stale":
		case "local-stale":
			return translate("Server backup is stale or newer than this device.");
	}
}

export function BackupSection({ token }: { token: string }) {
	const { t } = useI18n();
	const [state, setState] = useState<BackupState | "loading">("loading");
	const [password, setPassword] = useState("");
	const [confirm, setConfirm] = useState("");
	const [busy, setBusy] = useState<"save" | "delete" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);

	const refresh = useCallback(async () => {
		try {
			setState(await getServerBackupState(token));
		} catch {
			setState("unknown");
		}
	}, [token]);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	const canSave = password.length >= 8 && password === confirm;

	async function save(): Promise<void> {
		if (busy !== null || !canSave) return;
		setBusy("save");
		setError(null);
		setNotice(null);
		try {
			await uploadKeyBackup(token, password);
			notifyServerBackupChanged();
			setPassword("");
			setConfirm("");
			setState("backup");
			setNotice(t("Key backup saved"));
		} catch (err) {
			setError(
				err instanceof E2EBackupError
					? t("Backup password is invalid")
					: err instanceof Error
						? err.message
						: t("Could not save backup"),
			);
		} finally {
			setBusy(null);
		}
	}

	async function remove(): Promise<void> {
		if (busy !== null) return;
		setBusy("delete");
		setError(null);
		setNotice(null);
		try {
			await clearServerKeyBackup(token);
			notifyServerBackupChanged();
			setState("none");
			setNotice(t("Key backup deleted"));
		} catch (err) {
			setError(
				err instanceof Error ? err.message : t("Could not delete backup"),
			);
		} finally {
			setBusy(null);
		}
	}

	return (
		<View style={styles.card}>
			<Text style={styles.cardTitle}>{t("Server key backup")}</Text>
			<Text style={styles.meta}>{stateLabel(state)}</Text>
			<TextInput
				style={styles.input}
				placeholder={t("Backup password (min 8 chars)")}
				placeholderTextColor="#6b7280"
				secureTextEntry
				autoCapitalize="none"
				value={password}
				onChangeText={setPassword}
				editable={busy === null}
			/>
			<TextInput
				style={styles.input}
				placeholder={t("Confirm password")}
				placeholderTextColor="#6b7280"
				secureTextEntry
				autoCapitalize="none"
				value={confirm}
				onChangeText={setConfirm}
				editable={busy === null}
			/>
			<Pressable
				style={styles.primaryButton}
				disabled={!canSave || busy !== null}
				onPress={() => {
					void save();
				}}
			>
				{busy === "save" ? (
					<ActivityIndicator color="#fff" />
				) : (
					<Text style={styles.primaryButtonText}>
						{state === "backup"
							? t("Change backup password")
							: t("Save key backup")}
					</Text>
				)}
			</Pressable>
			{state === "backup" ? (
				<Pressable
					style={styles.secondaryButton}
					disabled={busy !== null}
					onPress={() => {
						Alert.alert(t("Delete key backup"), t("backup.deleteConfirm"), [
							{ text: t("Cancel"), style: "cancel" },
							{
								text: t("Delete"),
								style: "destructive",
								onPress: () => {
									void remove();
								},
							},
						]);
					}}
				>
					<Text style={styles.dangerText}>
						{busy === "delete" ? t("Deleting…") : t("Delete key backup")}
					</Text>
				</Pressable>
			) : null}
			{error !== null ? <Text style={styles.error}>{error}</Text> : null}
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
		gap: 8,
	},
	cardTitle: { color: "#f4f6fb", fontSize: 16, fontWeight: "700" },
	meta: { color: "#8f98ab", fontSize: 12 },
	input: {
		backgroundColor: "#11141a",
		color: "#f4f6fb",
		borderRadius: 10,
		paddingHorizontal: 14,
		paddingVertical: 11,
		fontSize: 15,
	},
	primaryButton: {
		backgroundColor: "#3b82f6",
		borderRadius: 10,
		paddingVertical: 11,
		alignItems: "center",
	},
	primaryButtonText: { color: "#fff", fontSize: 14, fontWeight: "600" },
	secondaryButton: {
		backgroundColor: "#1f2430",
		borderRadius: 10,
		paddingVertical: 10,
		alignItems: "center",
	},
	dangerText: { color: "#ff8a8a", fontSize: 14, fontWeight: "600" },
	error: { color: "#ff8a8a", fontSize: 13 },
	notice: { color: "#8fd19e", fontSize: 13 },
});

import { E2EBackupError } from "@fastchat/shared/e2ee/backup";
import {
	type BackupState,
	clearServerKeyBackup,
	getMyKeyPair,
	getServerBackupState,
	notifyServerBackupChanged,
	onServerBackupChanged,
	requestRecoveryAfterForgotPin,
	StaleKeyStateError,
	uploadKeyBackup,
} from "@fastchat/shared/e2ee/keys";
import {
	evaluateBackupPassword,
	MIN_BACKUP_PASSWORD_LENGTH,
} from "@fastchat/shared/utils/passwordStrength";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	ActivityIndicator,
	Alert,
	Pressable,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { useI18n } from "../../../i18n/store.ts";

interface BackupSectionProps {
	token: string;
	required?: boolean;
	onClose?: () => void;
	onSaved?: () => void;
	onSaveFailed?: () => void;
}

interface BackupCopy {
	title: string;
	body: string[];
	warning?: boolean;
}

function stateCopy(
	state: BackupState | "loading",
	t: ReturnType<typeof useI18n>["t"],
): BackupCopy {
	switch (state) {
		case "loading":
			return { title: t("backup.checking"), body: [] };
		case "backup":
			return {
				title: t("backup.enabledTitle"),
				body: [t("backup.enabledHint")],
			};
		case "none":
			return {
				title: t("backup.warningTitle"),
				body: [t("backup.warningMessage"), t("backup.warningNoRecovery")],
				warning: true,
			};
		case "legacy":
		case "stale":
		case "local-stale":
			return {
				title: t("backup.staleTitle"),
				body: [t("backup.staleHint")],
				warning: true,
			};
		case "unknown":
			return {
				title: t("backup.unknownTitle"),
				body: [t("backup.unknownHint")],
				warning: true,
			};
	}
}

function isStaleError(error: unknown): boolean {
	const code =
		typeof error === "object" && error !== null && "code" in error
			? (error as { code?: unknown }).code
			: undefined;
	return (
		error instanceof StaleKeyStateError ||
		code === "stale-key-backup" ||
		code === "stale-master-key"
	);
}

// eslint-disable-next-line max-lines-per-function, complexity -- screen composes multiple sections and callbacks.
export function BackupSection({
	token,
	required = false,
	onClose,
	onSaved,
	onSaveFailed,
}: BackupSectionProps) {
	const { t } = useI18n();
	const [state, setState] = useState<BackupState | "loading">("loading");
	const [localKeyPresent, setLocalKeyPresent] = useState<boolean | null>(null);
	const [password, setPassword] = useState("");
	const [confirm, setConfirm] = useState("");
	const [busy, setBusy] = useState<"save" | "delete" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [saveFailed, setSaveFailed] = useState(false);
	const [canRecover, setCanRecover] = useState(false);
	const aliveRef = useRef(true);

	useEffect(() => {
		aliveRef.current = true;
		return () => {
			aliveRef.current = false;
		};
	}, []);

	const refresh = useCallback(async () => {
		try {
			const [pair, backupState] = await Promise.all([
				getMyKeyPair().catch(() => null),
				getServerBackupState(token).catch(() => "unknown" as const),
			]);
			if (!aliveRef.current) return;
			setLocalKeyPresent(pair !== null);
			setState(backupState);
		} catch {
			if (aliveRef.current) setState("unknown");
		}
	}, [token]);

	useEffect(() => {
		void refresh();
		return onServerBackupChanged(() => {
			void refresh();
		});
	}, [refresh]);

	const hasLocalKey = localKeyPresent === true;
	const verdict = evaluateBackupPassword(password);
	const passwordError =
		password === "" || verdict === "ok"
			? null
			: verdict === "too-short"
				? t("backup.passwordTooShort", { min: MIN_BACKUP_PASSWORD_LENGTH })
				: verdict === "common"
					? t("backup.passwordCommon")
					: t("backup.passwordWeak");
	const canSave =
		hasLocalKey && verdict === "ok" && password === confirm && busy === null;

	async function save(): Promise<void> {
		if (!canSave) return;
		setBusy("save");
		setError(null);
		setNotice(null);
		setSaveFailed(false);
		setCanRecover(false);
		try {
			await uploadKeyBackup(token, password);
			notifyServerBackupChanged();
			setPassword("");
			setConfirm("");
			setState("backup");
			setNotice(t("Key backup saved"));
			onSaved?.();
		} catch (err) {
			setSaveFailed(true);
			onSaveFailed?.();
			if (isStaleError(err)) setCanRecover(true);
			setError(
				isStaleError(err)
					? t("backup.staleKey")
					: err instanceof E2EBackupError
						? t("backup.recoveryWrongPassword")
						: err instanceof Error
							? err.message
							: t("backup.saveFailed"),
			);
		} finally {
			if (aliveRef.current) setBusy(null);
		}
	}

	async function remove(): Promise<void> {
		if (busy !== null) return;
		setBusy("delete");
		setError(null);
		setNotice(null);
		setSaveFailed(false);
		setCanRecover(false);
		try {
			await clearServerKeyBackup(token);
			notifyServerBackupChanged();
			setState("none");
			setNotice(t("backup.doneDisabled"));
		} catch (err) {
			setError(
				err instanceof Error ? err.message : t("Could not delete backup"),
			);
		} finally {
			if (aliveRef.current) setBusy(null);
		}
	}

	function recover(): void {
		requestRecoveryAfterForgotPin(token);
		onClose?.();
	}

	const copy = stateCopy(state, t);
	const exists = state === "backup";
	const stale =
		state === "legacy" || state === "stale" || state === "local-stale";

	return (
		<View style={[styles.card, required ? styles.requiredCard : null]}>
			<Text style={styles.cardTitle}>{t("backup.title")}</Text>
			<Text
				style={[styles.stateTitle, copy.warning ? styles.warningText : null]}
			>
				{copy.title}
			</Text>
			{copy.body.map((line) => (
				<Text key={line} style={styles.meta}>
					{line}
				</Text>
			))}
			{state === "loading" ? <ActivityIndicator color="#7aa2ff" /> : null}
			{state === "unknown" ? (
				<Pressable
					style={styles.secondaryButton}
					disabled={busy !== null}
					onPress={() => {
						setState("loading");
						void refresh();
					}}
				>
					<Text style={styles.secondaryButtonText}>
						{t("backup.retryCheck")}
					</Text>
				</Pressable>
			) : null}
			{localKeyPresent === false ? (
				<Text style={styles.meta}>{t("backup.needLocalKey")}</Text>
			) : null}
			<TextInput
				testID="backup-password"
				style={styles.input}
				placeholder={t("backup.password")}
				placeholderTextColor="#6b7280"
				secureTextEntry
				autoCapitalize="none"
				value={password}
				onChangeText={(value) => {
					setPassword(value);
					setError(null);
				}}
				editable={hasLocalKey && busy === null}
			/>
			{passwordError !== null ? (
				<Text style={styles.fieldError}>{passwordError}</Text>
			) : null}
			<TextInput
				testID="backup-confirm"
				style={styles.input}
				placeholder={t("backup.confirm")}
				placeholderTextColor="#6b7280"
				secureTextEntry
				autoCapitalize="none"
				value={confirm}
				onChangeText={(value) => {
					setConfirm(value);
					setError(null);
				}}
				editable={hasLocalKey && busy === null}
			/>
			<Pressable
				testID="backup-save"
				style={[styles.primaryButton, !canSave ? styles.disabled : null]}
				disabled={!canSave}
				onPress={() => {
					void save();
				}}
			>
				{busy === "save" ? (
					<ActivityIndicator color="#fff" />
				) : (
					<Text style={styles.primaryButtonText}>
						{exists ? t("backup.change") : t("backup.save")}
					</Text>
				)}
			</Pressable>
			{exists ? (
				<Pressable
					style={styles.secondaryButton}
					disabled={!hasLocalKey || busy !== null}
					onPress={() => {
						Alert.alert(t("backup.delete"), t("backup.deleteConfirm"), [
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
						{busy === "delete" ? t("Deleting…") : t("backup.delete")}
					</Text>
				</Pressable>
			) : null}
			{canRecover || stale ? (
				<Pressable
					style={styles.secondaryButton}
					disabled={busy !== null}
					onPress={recover}
				>
					<Text style={styles.linkText}>{t("backup.recoveryRecover")}</Text>
				</Pressable>
			) : null}
			{error !== null ? <Text style={styles.error}>{error}</Text> : null}
			{notice !== null ? <Text style={styles.notice}>{notice}</Text> : null}
			{required && saveFailed && onClose !== undefined ? (
				<Pressable
					testID="backup-continue-without"
					style={styles.quietButton}
					disabled={busy !== null}
					onPress={onClose}
				>
					<Text style={styles.linkText}>{t("backup.continueWithout")}</Text>
				</Pressable>
			) : null}
			{required && stale ? (
				<Text style={styles.meta}>{t("backup.warningNoRecovery")}</Text>
			) : null}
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
	requiredCard: { marginHorizontal: 0, backgroundColor: "transparent" },
	cardTitle: { color: "#f4f6fb", fontSize: 16, fontWeight: "700" },
	stateTitle: { color: "#cdd5e4", fontSize: 13, fontWeight: "600" },
	warningText: { color: "#f3b562" },
	meta: { color: "#8f98ab", fontSize: 12 },
	input: {
		backgroundColor: "#11141a",
		color: "#f4f6fb",
		borderRadius: 10,
		paddingHorizontal: 14,
		paddingVertical: 11,
		fontSize: 15,
	},
	fieldError: { color: "#ff8a8a", fontSize: 12 },
	primaryButton: {
		backgroundColor: "#3b82f6",
		borderRadius: 10,
		paddingVertical: 11,
		alignItems: "center",
	},
	primaryButtonText: { color: "#fff", fontSize: 14, fontWeight: "600" },
	disabled: { opacity: 0.45 },
	secondaryButton: {
		backgroundColor: "#1f2430",
		borderRadius: 10,
		paddingVertical: 10,
		alignItems: "center",
	},
	secondaryButtonText: { color: "#cdd5e4", fontSize: 14, fontWeight: "600" },
	dangerText: { color: "#ff8a8a", fontSize: 14, fontWeight: "600" },
	linkText: { color: "#9fc0ff", fontSize: 14, fontWeight: "600" },
	quietButton: { alignItems: "center", paddingVertical: 6 },
	error: { color: "#ff8a8a", fontSize: 13 },
	notice: { color: "#8fd19e", fontSize: 13 },
});

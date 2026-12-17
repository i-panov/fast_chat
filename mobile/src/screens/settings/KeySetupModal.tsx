import {
	clearPendingKeyConfirmations,
	confirmIdentityReplacement,
	createNewKey,
	IdentityReplacementRequiredError,
	onIdentityReplacementNeeded,
	onNewKeyConfirmationNeeded,
} from "@fastchat/shared/e2ee/keys";
import { useEffect, useState } from "react";
import {
	ActivityIndicator,
	Modal,
	Pressable,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useI18n } from "../../i18n/store.ts";

interface KeySetupModalProps {
	activeToken: string | null;
	activeScope: string;
}

type AskMode = "new" | "replace-identity";

export function KeySetupModal({
	activeToken,
	activeScope,
}: KeySetupModalProps) {
	const { t } = useI18n();
	const [modalToken, setModalToken] = useState<string | null>(null);
	const [mode, setMode] = useState<AskMode>("new");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		setModalToken(null);
		setMode("new");
		setBusy(false);
		setError(null);
		if (activeToken === null) return;
		const accepted = (token: string, scope?: string): boolean => {
			if (scope !== undefined && scope === activeScope) return true;
			return scope === undefined && token === activeToken;
		};
		const offNew = onNewKeyConfirmationNeeded((token, scope) => {
			if (!accepted(token, scope)) return;
			setMode("new");
			setModalToken(activeToken);
			setError(null);
		});
		const offIdentity = onIdentityReplacementNeeded((token, scope) => {
			if (!accepted(token, scope)) return;
			setMode("replace-identity");
			setModalToken(activeToken);
			setError(null);
		});
		return () => {
			offNew();
			offIdentity();
		};
	}, [activeScope, activeToken]);

	if (modalToken === null || activeToken === null) return null;
	const token = activeToken;
	const replacing = mode === "replace-identity";

	function close(): void {
		clearPendingKeyConfirmations(activeScope);
		setModalToken(null);
		setError(null);
	}

	async function confirm(): Promise<void> {
		if (busy || modalToken !== token) return;
		setBusy(true);
		setError(null);
		try {
			if (replacing) confirmIdentityReplacement();
			await createNewKey(token);
			setModalToken(null);
		} catch (err) {
			if (!(err instanceof IdentityReplacementRequiredError)) {
				setError(t("error.newKeyFailed"));
			}
		} finally {
			setBusy(false);
		}
	}

	return (
		<Modal visible transparent animationType="fade" onRequestClose={close}>
			<View style={styles.backdrop}>
				<View style={styles.card}>
					<Text style={styles.title}>
						{t(
							replacing ? "backup.identityReplaceTitle" : "backup.newKeyTitle",
						)}
					</Text>
					<Text style={styles.alertTitle}>
						{t(
							replacing
								? "backup.identityReplaceAlertTitle"
								: "backup.newKeyAlertTitle",
						)}
					</Text>
					<Text style={styles.body}>
						{t(
							replacing
								? "backup.identityReplacePrompt"
								: "backup.newKeyPrompt",
						)}
					</Text>
					<Text style={styles.warning}>
						{t(
							replacing
								? "backup.identityReplaceWarning"
								: "backup.newKeyWarning",
						)}
					</Text>
					<Text style={styles.body}>
						{t(
							replacing
								? "backup.identityReplaceAdvice"
								: "backup.newKeyAdvice",
						)}
					</Text>
					{error !== null ? <Text style={styles.error}>{error}</Text> : null}
					<View style={styles.row}>
						<Pressable style={styles.secondaryButton} onPress={close}>
							<Text style={styles.secondaryButtonText}>{t("Close")}</Text>
						</Pressable>
						<Pressable
							testID="key-create"
							style={[styles.primaryButton, replacing && styles.dangerButton]}
							disabled={busy}
							onPress={() => {
								void confirm();
							}}
						>
							{busy ? (
								<ActivityIndicator color="#fff" />
							) : (
								<Text style={styles.primaryButtonText}>
									{t(
										replacing
											? "backup.identityReplaceConfirm"
											: "backup.newKeyConfirm",
									)}
								</Text>
							)}
						</Pressable>
					</View>
				</View>
			</View>
		</Modal>
	);
}

const styles = StyleSheet.create({
	backdrop: {
		flex: 1,
		backgroundColor: "rgba(0,0,0,0.7)",
		justifyContent: "center",
		padding: 16,
	},
	card: {
		backgroundColor: "#1a1d24",
		borderRadius: 16,
		padding: 18,
		gap: 8,
	},
	title: { color: "#f4f6fb", fontSize: 18, fontWeight: "700" },
	alertTitle: { color: "#f3b562", fontSize: 14, fontWeight: "700" },
	body: { color: "#cdd5e4", fontSize: 13 },
	warning: { color: "#ffb4b4", fontSize: 13, fontWeight: "600" },
	error: { color: "#ff8a8a", fontSize: 12 },
	row: { flexDirection: "row", gap: 8, marginTop: 6 },
	secondaryButton: {
		flex: 1,
		backgroundColor: "#1f2430",
		borderRadius: 10,
		paddingVertical: 11,
		alignItems: "center",
	},
	secondaryButtonText: { color: "#cdd5e4", fontSize: 13, fontWeight: "600" },
	primaryButton: {
		flex: 2,
		backgroundColor: "#3b82f6",
		borderRadius: 10,
		paddingVertical: 11,
		alignItems: "center",
		justifyContent: "center",
	},
	dangerButton: { backgroundColor: "#b91c1c" },
	primaryButtonText: { color: "#fff", fontSize: 13, fontWeight: "600" },
});

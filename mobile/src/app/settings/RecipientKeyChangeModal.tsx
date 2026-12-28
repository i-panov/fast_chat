import { identityFingerprint } from "@fastchat/shared/e2ee/crypto";
import {
	confirmRecipientKeyChange,
	getAccountScope,
	onRecipientKeyChanged,
	type RecipientKeyChange,
} from "@fastchat/shared/e2ee/keys";
import { useEffect, useState } from "react";
import {
	ActivityIndicator,
	Alert,
	Modal,
	Pressable,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useI18n } from "../../i18n/store.ts";
import { colors, fontSizes, radii, spacing } from "../../platform/theme.ts";

interface PendingChange extends RecipientKeyChange {
	scope: string;
	previousFingerprint: string;
	receivedFingerprint: string;
}

interface RecipientKeyChangeModalProps {
	activeToken: string | null;
	activeScope: string | null;
}

// The shared encryption layer emits this when a contact's pinned encryption
// key changes. Sending fails closed until the user compares the old and new
// fingerprints and explicitly trusts the new key, as on the web client.
export function RecipientKeyChangeModal({
	activeToken,
	activeScope,
}: RecipientKeyChangeModalProps) {
	const { t } = useI18n();
	const [change, setChange] = useState<PendingChange | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		setChange(null);
		setError(null);
		setBusy(false);
		if (activeToken === null || activeScope === null) return;
		let alive = true;
		const off = onRecipientKeyChanged((event) => {
			if (!alive) return;
			let scope: string;
			try {
				scope = getAccountScope();
			} catch {
				scope = "";
			}
			if (scope === "" || scope !== activeScope) return;
			if (event.confirmed === true) {
				setChange((current) =>
					current !== null && current.userId === event.userId ? null : current,
				);
				return;
			}
			if (event.previousKey === undefined || event.receivedKey === undefined) {
				Alert.alert(t("localLock.recipientKeyChanged"));
				return;
			}
			const previousKey = event.previousKey;
			const receivedKey = event.receivedKey;
			const userId = event.userId;
			void Promise.all([
				identityFingerprint(previousKey).catch(() => previousKey),
				identityFingerprint(receivedKey).catch(() => receivedKey),
			]).then(([previousFingerprint, receivedFingerprint]) => {
				if (!alive) return;
				setError(null);
				setChange({
					userId,
					previousKey,
					receivedKey,
					scope,
					previousFingerprint,
					receivedFingerprint,
				});
			});
		});
		return () => {
			alive = false;
			off();
		};
	}, [activeScope, activeToken, t]);

	async function confirm(): Promise<void> {
		if (change === null || busy || change.receivedKey === undefined) return;
		let scope: string;
		try {
			scope = getAccountScope();
		} catch {
			scope = "";
		}
		if (scope === "" || scope !== change.scope) {
			setChange(null);
			return;
		}
		setBusy(true);
		setError(null);
		try {
			await confirmRecipientKeyChange(change.userId, change.receivedKey);
			setChange(null);
		} catch {
			setError(t("localLock.error.failed"));
		} finally {
			setBusy(false);
		}
	}

	if (change === null) return null;

	return (
		<Modal visible transparent animationType="fade" onRequestClose={() => {}}>
			<View style={styles.backdrop}>
				<View testID="recipient-key-modal" style={styles.card}>
					<Text style={styles.title}>
						{t("localLock.recipientKeyChangeTitle")}
					</Text>
					<Text style={styles.body}>
						{t("localLock.recipientKeyChangeBody", {
							userId: change.userId,
						})}
					</Text>
					<Text style={styles.label}>{t("localLock.recipientKeyOld")}</Text>
					<Text style={styles.fingerprint}>{change.previousFingerprint}</Text>
					<Text style={styles.label}>{t("localLock.recipientKeyNew")}</Text>
					<Text style={styles.fingerprint}>{change.receivedFingerprint}</Text>
					{error !== null ? <Text style={styles.error}>{error}</Text> : null}
					<View style={styles.actions}>
						<Pressable
							testID="recipient-key-cancel"
							style={styles.secondaryButton}
							disabled={busy}
							onPress={() => setChange(null)}
						>
							<Text style={styles.secondaryButtonText}>
								{t("localLock.recipientKeyCancel")}
							</Text>
						</Pressable>
						<Pressable
							testID="recipient-key-confirm"
							style={styles.primaryButton}
							disabled={busy}
							onPress={() => {
								void confirm();
							}}
						>
							{busy ? (
								<ActivityIndicator color="#fff" size="small" />
							) : (
								<Text style={styles.primaryButtonText}>
									{t("localLock.recipientKeyConfirm")}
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
		backgroundColor: colors.overlay,
		justifyContent: "center",
		padding: spacing.lg,
	},
	card: {
		backgroundColor: colors.surface,
		borderRadius: radii.lg,
		borderWidth: 1,
		borderColor: colors.border,
		padding: spacing.lg,
		gap: spacing.sm,
	},
	title: { color: colors.text, fontSize: fontSizes.lg, fontWeight: "700" },
	body: { color: colors.muted, fontSize: fontSizes.sm },
	label: { color: colors.muted, fontSize: fontSizes.xs, marginTop: spacing.xs },
	fingerprint: {
		color: colors.text,
		fontSize: fontSizes.sm,
		fontFamily: "monospace",
	},
	error: { color: colors.dangerSoft, fontSize: fontSizes.sm },
	actions: {
		flexDirection: "row",
		justifyContent: "flex-end",
		gap: spacing.sm,
		marginTop: spacing.sm,
	},
	secondaryButton: {
		backgroundColor: colors.surfaceRaised,
		borderRadius: radii.md,
		paddingHorizontal: spacing.md,
		paddingVertical: spacing.sm,
	},
	secondaryButtonText: { color: colors.text, fontSize: fontSizes.sm },
	primaryButton: {
		backgroundColor: colors.accentStrong,
		borderRadius: radii.md,
		minWidth: 110,
		alignItems: "center",
		paddingHorizontal: spacing.md,
		paddingVertical: spacing.sm,
	},
	primaryButtonText: {
		color: colors.text,
		fontSize: fontSizes.sm,
		fontWeight: "600",
	},
});

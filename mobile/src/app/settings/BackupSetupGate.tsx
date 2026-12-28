import {
	getMyKeyPair,
	getServerBackupState,
	onServerBackupChanged,
	requestRecoveryAfterForgotPin,
} from "@fastchat/shared/e2ee/keys";
import { useEffect, useRef, useState } from "react";
import {
	AppState,
	Modal,
	ScrollView,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useI18n } from "../../i18n/store.ts";
import { colors, fontSizes, radii, spacing } from "../../platform/theme.ts";
import { BackupSection } from "../../screens/settings/security/BackupSection.tsx";
import { useLocalLockRevision } from "../hooks/useLocalLockRevision.ts";

const dismissedScopes = new Set<string>();

interface BackupSetupGateProps {
	token: string | null;
	scope: string | null;
}

// Mirrors the web BackupSetupGate: after a local key appears, a missing or
// stale server backup is shown as a blocking dialog so a new device can still
// recover the account later. Network failures stay neutral ("unknown") and do
// not lock the user in an unclosable modal.
export function BackupSetupGate({ token, scope }: BackupSetupGateProps) {
	const { t } = useI18n();
	const lockRevision = useLocalLockRevision();
	const [required, setRequired] = useState(false);
	const aliveRef = useRef(true);
	const dismissedRef = useRef<string | null>(null);

	useEffect(() => {
		aliveRef.current = true;
		return () => {
			aliveRef.current = false;
		};
	}, []);

	useEffect(() => {
		void lockRevision;
		if (token === null || scope === null || scope === "") {
			setRequired(false);
			return;
		}
		let cancelled = false;
		const check = async () => {
			try {
				if (dismissedScopes.has(scope) || dismissedRef.current === scope) {
					if (!cancelled) setRequired(false);
					return;
				}
				const pair = await getMyKeyPair(scope);
				if (cancelled) return;
				if (pair === null) {
					setRequired(false);
					return;
				}
				const state = await getServerBackupState(token, scope).catch(
					() => "unknown" as const,
				);
				if (cancelled || !aliveRef.current) return;
				if (state === "local-stale") {
					requestRecoveryAfterForgotPin(token);
					setRequired(false);
					return;
				}
				setRequired(
					state === "none" || state === "legacy" || state === "stale",
				);
			} catch {
				if (!cancelled) setRequired(false);
			}
		};
		void check();
		const subscription = AppState.addEventListener("change", (next) => {
			if (next === "active") void check();
		});
		const offBackup = onServerBackupChanged(() => {
			void check();
		});
		return () => {
			cancelled = true;
			subscription.remove();
			offBackup();
		};
	}, [token, scope, lockRevision]);

	function dismiss(): void {
		if (scope !== null) {
			dismissedScopes.add(scope);
			dismissedRef.current = scope;
		}
		setRequired(false);
	}

	if (!required || token === null || scope === null) return null;

	return (
		<Modal visible transparent animationType="fade" onRequestClose={() => {}}>
			<View style={styles.backdrop}>
				<View style={styles.card}>
					<Text style={styles.title}>{t("backup.title")}</Text>
					<ScrollView
						contentContainerStyle={styles.content}
						keyboardShouldPersistTaps="handled"
					>
						<BackupSection
							token={token}
							required
							onSaved={dismiss}
							onClose={dismiss}
						/>
					</ScrollView>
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
		padding: spacing.md,
	},
	card: {
		maxHeight: "88%",
		backgroundColor: colors.surface,
		borderRadius: radii.lg,
		borderWidth: 1,
		borderColor: colors.border,
		padding: spacing.md,
		gap: spacing.sm,
	},
	title: { color: colors.text, fontSize: fontSizes.lg, fontWeight: "700" },
	content: { gap: spacing.sm, paddingBottom: spacing.sm },
});

import { hasPinLock } from "@fastchat/shared/e2ee/keys";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text } from "react-native";
import { useLocalLockRevision } from "../../app/hooks/useLocalLockRevision.ts";
import { useMobileLocalLock } from "../../app/hooks/useMobileLocalLock.ts";
import { useSystemBack } from "../../app/navigation/useSystemBack.ts";
import { useI18n } from "../../i18n/store.ts";
import { colors, fontSizes, radii, spacing } from "../../platform/theme.ts";
import { SettingsHeader } from "./components/SettingsList.tsx";
import { RecoveryScreen } from "./RecoveryScreen.tsx";
import { BackupSection } from "./security/BackupSection.tsx";
import { IdentitySection } from "./security/IdentitySection.tsx";
import { LocalPinSection } from "./security/LocalPinSection.tsx";
import { RotationSection } from "./security/RotationSection.tsx";

interface SecurityScreenProps {
	token: string;
	onBack: () => void;
}

export function SecurityScreen({ token, onBack }: SecurityScreenProps) {
	const { t } = useI18n();
	const [recoveryOpen, setRecoveryOpen] = useState(false);
	const lock = useMobileLocalLock(token);
	const lockRevision = useLocalLockRevision();
	const [pinEnabled, setPinEnabled] = useState(false);
	useEffect(() => {
		void lockRevision;
		let alive = true;
		void hasPinLock()
			.then((value) => {
				if (alive) setPinEnabled(value);
			})
			.catch(() => undefined);
		return () => {
			alive = false;
		};
	}, [lockRevision]);
	useSystemBack(true, () => {
		if (!recoveryOpen) return false;
		setRecoveryOpen(false);
		return true;
	});

	if (recoveryOpen) {
		return (
			<RecoveryScreen
				token={token}
				onBack={() => setRecoveryOpen(false)}
				onDone={() => setRecoveryOpen(false)}
			/>
		);
	}

	return (
		<ScrollView style={styles.root} contentContainerStyle={styles.content}>
			<SettingsHeader title={t("Security & backup")} onBack={onBack} />
			<Pressable
				style={styles.recoveryButton}
				onPress={() => setRecoveryOpen(true)}
			>
				<Text style={styles.recoveryButtonText}>
					{t("Restore from backup")}
				</Text>
			</Pressable>
			<IdentitySection />
			<LocalPinSection locked={lock.locked} token={token} />
			<BackupSection token={token} />
			<RotationSection token={token} lockEnabled={pinEnabled} />
		</ScrollView>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: colors.bg },
	content: { paddingBottom: spacing.xl + spacing.sm },
	recoveryButton: {
		marginHorizontal: spacing.lg,
		marginTop: spacing.lg,
		backgroundColor: colors.surfaceRaised,
		borderRadius: radii.md,
		paddingVertical: spacing.md - 1,
		alignItems: "center",
	},
	recoveryButtonText: {
		color: colors.text,
		fontSize: fontSizes.sm,
		fontWeight: "600",
	},
});

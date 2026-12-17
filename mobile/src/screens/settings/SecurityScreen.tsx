import { hasPinLock } from "@fastchat/shared/e2ee/keys";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useLocalLockRevision } from "../../app/hooks/useLocalLockRevision.ts";
import { useMobileLocalLock } from "../../app/hooks/useMobileLocalLock.ts";
import { useI18n } from "../../i18n/store.ts";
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
			<View style={styles.header}>
				<Pressable style={styles.backButton} onPress={onBack}>
					<Text style={styles.backText}>{t("‹ Profile")}</Text>
				</Pressable>
				<Text style={styles.title}>{t("Security & backup")}</Text>
			</View>
			<Pressable
				style={styles.recoveryButton}
				onPress={() => setRecoveryOpen(true)}
			>
				<Text style={styles.recoveryButtonText}>
					{t("Restore from backup")}
				</Text>
			</Pressable>
			<IdentitySection />
			<LocalPinSection locked={lock.locked} />
			<BackupSection token={token} />
			<RotationSection token={token} lockEnabled={pinEnabled} />
		</ScrollView>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: "#0f1115" },
	content: { paddingBottom: 30, gap: 12 },
	header: {
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		paddingHorizontal: 12,
		paddingVertical: 12,
		borderBottomWidth: 1,
		borderBottomColor: "#222632",
	},
	backButton: { paddingVertical: 4, paddingRight: 6 },
	backText: { color: "#7aa2ff", fontSize: 16 },
	title: { color: "#f4f6fb", fontSize: 18, fontWeight: "700" },
	recoveryButton: {
		marginHorizontal: 12,
		backgroundColor: "#1f2430",
		borderRadius: 10,
		paddingVertical: 11,
		alignItems: "center",
	},
	recoveryButtonText: { color: "#cdd5e4", fontSize: 14, fontWeight: "600" },
});

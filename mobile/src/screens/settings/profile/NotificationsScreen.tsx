import { ScrollView, StyleSheet } from "react-native";
import { useI18n } from "../../../i18n/store.ts";
import { colors, spacing } from "../../../platform/theme.ts";
import { SettingsHeader } from "../components/SettingsList.tsx";
import { NotificationsCard } from "../NotificationsCard.tsx";

interface NotificationsScreenProps {
	token: string;
	onBack: () => void;
}

export function NotificationsScreen({
	token,
	onBack,
}: NotificationsScreenProps) {
	const { t } = useI18n();
	return (
		<ScrollView style={styles.root} contentContainerStyle={styles.content}>
			<SettingsHeader title={t("Notifications")} onBack={onBack} />
			<NotificationsCard token={token} />
		</ScrollView>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: colors.bg },
	content: { paddingBottom: spacing.xl * 2 },
});

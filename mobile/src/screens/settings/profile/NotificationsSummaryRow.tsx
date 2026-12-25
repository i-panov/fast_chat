import { useI18n } from "../../../i18n/store.ts";
import { SettingsRow } from "../components/SettingsList.tsx";
import {
	NO_DISTRIBUTOR_KEY,
	usePushNotificationsCard,
} from "../usePushNotificationsCard.ts";

type Translate = (key: string) => string;

function statusLabel(
	card: ReturnType<typeof usePushNotificationsCard>,
	t: Translate,
): string {
	if (card.diagnostics === null) return t("Checking...");
	if (!card.permissionGranted) return t("Permission required");
	if (!card.hasDistributor) return t(NO_DISTRIBUTOR_KEY);
	if (!card.hasEndpoint) return t("Not connected");
	if (card.serverStatus === "synced") return t("Connected");
	if (card.serverStatus === "error") return t("Server error");
	if (card.serverStatus === "checking") return t("Checking...");
	return t("Not connected");
}

export function NotificationsSummaryRow({
	token,
	onPress,
	last,
}: {
	token?: string;
	onPress: () => void;
	last?: boolean;
}) {
	const { t } = useI18n();
	const card = usePushNotificationsCard(token);
	return (
		<SettingsRow
			testID="profile-notifications"
			icon="notifications-outline"
			label={t("Push notifications")}
			subtitle={statusLabel(card, t)}
			onPress={onPress}
			last={last}
		/>
	);
}

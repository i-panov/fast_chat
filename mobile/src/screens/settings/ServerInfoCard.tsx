import { getConfig } from "@fastchat/shared/api/misc";
import { useCallback, useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useI18n } from "../../i18n/store.ts";
import {
	formatVersionFooter,
	mobileClientVersion,
	mobilePlatformLabel,
} from "../../platform/appVersion.ts";
import { getCachedServerAddress } from "../../platform/serverAddress.ts";

// A signed-in session is bound to the server it authenticated against:
// switching servers here would point the stored session/keys at a backend
// that has never seen this account. Address entry/change only happens on
// the logged-out server-address screen.
export function ServerInfoCard() {
	const { t } = useI18n();
	const [serverBuild, setServerBuild] = useState<string | null>(null);
	const [address, setAddress] = useState<string | null>(
		getCachedServerAddress(),
	);

	const refresh = useCallback(async () => {
		setAddress(getCachedServerAddress());
		try {
			const cfg = await getConfig();
			const build =
				typeof cfg.buildNumber === "string" && cfg.buildNumber.trim() !== ""
					? cfg.buildNumber.trim()
					: null;
			setServerBuild(build);
		} catch {
			setServerBuild(null);
		}
	}, []);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	return (
		<View style={styles.card}>
			<Text style={styles.cardTitle}>{t("Server")}</Text>
			{address !== null ? <Text style={styles.meta}>{address}</Text> : null}
			<Text style={styles.meta}>
				{formatVersionFooter(mobileClientVersion(), serverBuild)}
			</Text>
			<Text style={styles.meta}>{mobilePlatformLabel()}</Text>
		</View>
	);
}

const styles = StyleSheet.create({
	card: {
		marginHorizontal: 12,
		backgroundColor: "#1a1d24",
		borderRadius: 14,
		padding: 16,
		gap: 10,
	},
	cardTitle: { color: "#f4f6fb", fontSize: 16, fontWeight: "700" },
	meta: { color: "#8f98ab", fontSize: 12 },
});

import { getConfig } from "@fastchat/shared/api/misc";
import { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "../../i18n/store.ts";
import {
	formatVersionFooter,
	mobileClientVersion,
	mobilePlatformLabel,
} from "../../platform/appVersion.ts";
import { expoSecureValueStore } from "../../platform/expoSecureStore.ts";
import {
	clearServerAddress,
	getCachedServerAddress,
} from "../../platform/serverAddress.ts";

interface ServerInfoCardProps {
	// Called after the saved address is cleared; App shows ServerAddressScreen.
	onChangeServer?: () => void;
}

export function ServerInfoCard({ onChangeServer }: ServerInfoCardProps) {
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

	async function changeServer(): Promise<void> {
		await clearServerAddress(expoSecureValueStore);
		setAddress(null);
		onChangeServer?.();
	}

	return (
		<View style={styles.card}>
			<Text style={styles.cardTitle}>{t("Server")}</Text>
			{address !== null ? <Text style={styles.meta}>{address}</Text> : null}
			<Text style={styles.meta}>
				{formatVersionFooter(mobileClientVersion(), serverBuild)}
			</Text>
			<Text style={styles.meta}>{mobilePlatformLabel()}</Text>
			<Pressable
				testID="server-change"
				style={styles.secondaryButton}
				onPress={() => {
					void changeServer();
				}}
			>
				<Text style={styles.secondaryButtonText}>{t("Change server")}</Text>
			</Pressable>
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
	secondaryButton: {
		backgroundColor: "#1f2430",
		borderRadius: 10,
		paddingVertical: 11,
		alignItems: "center",
	},
	secondaryButtonText: { color: "#cdd5e4", fontSize: 14, fontWeight: "600" },
});

import { getConfig } from "@fastchat/shared/api/misc";
import { useCallback, useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
	formatVersionFooter,
	mobileClientVersion,
	mobilePlatformLabel,
} from "../../../platform/appVersion.ts";
import { getCachedServerAddress } from "../../../platform/serverAddress.ts";
import { colors, fontSizes, spacing } from "../../../platform/theme.ts";

// A signed-in session is bound to the server it authenticated against:
// switching servers here would point the stored session/keys at a backend
// that has never seen this account. Address entry/change only happens on
// the logged-out server-address screen.
export function ServerInfoCard() {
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
		<View testID="profile-server-info" style={styles.footer}>
			{address !== null ? (
				<Text style={styles.text} numberOfLines={1} selectable>
					{address}
				</Text>
			) : null}
			<Text style={styles.text}>
				{formatVersionFooter(mobileClientVersion(), serverBuild)}
			</Text>
			<Text style={styles.text}>{mobilePlatformLabel()}</Text>
		</View>
	);
}

const styles = StyleSheet.create({
	footer: {
		marginTop: spacing.xl,
		marginHorizontal: spacing.lg,
		alignItems: "center",
		gap: 3,
	},
	text: {
		color: colors.mutedSoft,
		fontSize: fontSizes.xs,
		textAlign: "center",
	},
});

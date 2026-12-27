import { adminListBots, adminPatchBot } from "@fastchat/shared/api";
import type { AdminBot } from "@fastchat/shared/api/admin";
import { useCallback, useEffect, useState } from "react";
import {
	ActivityIndicator,
	Alert,
	FlatList,
	Pressable,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useI18n } from "../../i18n/store.ts";

export function AdminBots({ token }: { token: string }) {
	const { t } = useI18n();
	const [bots, setBots] = useState<AdminBot[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const response = await adminListBots(token);
			setBots(response.bots);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("Could not load bots"));
		} finally {
			setLoading(false);
		}
	}, [t, token]);

	useEffect(() => {
		void load();
	}, [load]);

	async function toggle(bot: AdminBot): Promise<void> {
		setError(null);
		try {
			await adminPatchBot(token, bot.id, !bot.isActive);
			setBots((current) =>
				current.map((item) =>
					item.id === bot.id ? { ...item, isActive: !item.isActive } : item,
				),
			);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("Update failed"));
		}
	}

	return (
		<View style={styles.root}>
			{loading ? <ActivityIndicator color="#7aa2ff" /> : null}
			{error !== null ? <Text style={styles.error}>{error}</Text> : null}
			<FlatList
				data={bots}
				keyExtractor={(item) => item.id}
				contentContainerStyle={styles.list}
				renderItem={({ item }) => (
					<View style={styles.row}>
						<Text style={styles.title}>
							@{item.username} · {item.displayName}
						</Text>
						<Text style={styles.meta}>
							owner {item.ownerUsername} · {item.encryptionMode} ·{" "}
							{item.isActive ? t("active") : t("disabled")}
							{item.isMaster ? ` · ${t("master")}` : ""}
						</Text>
						<Pressable
							style={styles.button}
							onPress={() => {
								Alert.alert(
									item.isActive ? t("admin.disable") : t("admin.enable"),
									item.isActive
										? t("admin.disableBotConfirm")
										: t("admin.enableBotConfirm"),
									[
										{ text: t("Cancel"), style: "cancel" },
										{
											text: item.isActive
												? t("admin.disable")
												: t("admin.enable"),
											style: item.isActive ? "destructive" : "default",
											onPress: () => {
												void toggle(item);
											},
										},
									],
								);
							}}
						>
							<Text style={styles.buttonText}>
								{item.isActive ? t("Disable") : t("Enable")}
							</Text>
						</Pressable>
					</View>
				)}
			/>
		</View>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, padding: 12 },
	list: { gap: 8, paddingBottom: 20 },
	row: {
		backgroundColor: "#1a1d24",
		borderRadius: 12,
		padding: 12,
		gap: 4,
	},
	title: { color: "#f4f6fb", fontSize: 14, fontWeight: "600" },
	meta: { color: "#8f98ab", fontSize: 11 },
	button: {
		alignSelf: "flex-start",
		backgroundColor: "#1f2430",
		borderRadius: 8,
		paddingHorizontal: 9,
		paddingVertical: 6,
		marginTop: 4,
	},
	buttonText: { color: "#cdd5e4", fontSize: 12, fontWeight: "600" },
	error: { color: "#ff8a8a", fontSize: 12 },
});

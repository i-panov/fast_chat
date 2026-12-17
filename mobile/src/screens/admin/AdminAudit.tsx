import { adminListAudit } from "@fastchat/shared/api";
import type { AdminAuditEntry } from "@fastchat/shared/api/admin";
import { useEffect, useState } from "react";
import {
	ActivityIndicator,
	FlatList,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useI18n } from "../../i18n/store.ts";

export function AdminAudit({ token }: { token: string }) {
	const { t } = useI18n();
	const [entries, setEntries] = useState<AdminAuditEntry[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let alive = true;
		setLoading(true);
		void adminListAudit(token)
			.then((response) => {
				if (alive) setEntries(response.entries);
			})
			.catch((err: unknown) => {
				if (alive) {
					setError(
						err instanceof Error ? err.message : t("Could not load audit"),
					);
				}
			})
			.finally(() => {
				if (alive) setLoading(false);
			});
		return () => {
			alive = false;
		};
	}, [t, token]);

	return (
		<View style={styles.root}>
			{loading ? <ActivityIndicator color="#7aa2ff" /> : null}
			{error !== null ? <Text style={styles.error}>{error}</Text> : null}
			<FlatList
				data={entries}
				keyExtractor={(item) => item.id}
				contentContainerStyle={styles.list}
				renderItem={({ item }) => (
					<View style={styles.row}>
						<Text style={styles.title}>{item.action}</Text>
						<Text style={styles.meta}>
							{item.actorId} → {item.targetType} {item.targetId}
						</Text>
						{item.detail !== undefined ? (
							<Text style={styles.meta}>{item.detail}</Text>
						) : null}
						<Text style={styles.time}>{item.createdAt}</Text>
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
		gap: 2,
	},
	title: { color: "#f4f6fb", fontSize: 13, fontWeight: "600" },
	meta: { color: "#8f98ab", fontSize: 11 },
	time: { color: "#6f7a8f", fontSize: 10 },
	error: { color: "#ff8a8a", fontSize: 12 },
});

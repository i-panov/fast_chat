import { adminListAudit } from "@fastchat/shared/api";
import type { AdminAuditEntry } from "@fastchat/shared/api/admin";
import { formatDateTime } from "@fastchat/shared/utils/chat";
import { useEffect, useState } from "react";
import {
	ActivityIndicator,
	FlatList,
	Pressable,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useI18n } from "../../i18n/store.ts";

const ACTION_KEYS: Record<string, string> = {
	"user.admin": "admin.actionUserAdmin",
	"user.ban": "admin.actionUserBan",
	"chat.delete": "admin.actionChatDelete",
	"message.delete": "admin.actionMessageDelete",
	"bot.active": "admin.actionBotActive",
};

function actionLabel(
	action: string,
	t: ReturnType<typeof useI18n>["t"],
): string {
	const key = ACTION_KEYS[action];
	return key === undefined ? action : t(key);
}

export function AdminAudit({ token }: { token: string }) {
	const { t } = useI18n();
	const [entries, setEntries] = useState<AdminAuditEntry[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [version, setVersion] = useState(0);

	useEffect(() => {
		void version;
		let alive = true;
		setLoading(true);
		setError(null);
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
	}, [t, token, version]);

	return (
		<View style={styles.root}>
			<Pressable
				testID="admin-audit-refresh"
				style={styles.refreshButton}
				disabled={loading}
				onPress={() => setVersion((value) => value + 1)}
			>
				<Text style={styles.refreshText}>
					{loading ? t("Loading…") : t("admin.refresh")}
				</Text>
			</Pressable>
			{loading ? <ActivityIndicator color="#7aa2ff" /> : null}
			{error !== null ? <Text style={styles.error}>{error}</Text> : null}
			<FlatList
				data={entries}
				keyExtractor={(item) => item.id}
				contentContainerStyle={styles.list}
				ListEmptyComponent={
					!loading && error === null ? (
						<Text style={styles.meta}>{t("admin.empty")}</Text>
					) : undefined
				}
				renderItem={({ item }) => (
					<View style={styles.row}>
						<Text style={styles.title}>{actionLabel(item.action, t)}</Text>
						<Text style={styles.meta}>
							{t("admin.actor")}: {item.actorId}
						</Text>
						<Text style={styles.meta}>
							{t("admin.target")}: {item.targetType}:{item.targetId}
							{item.detail !== undefined ? ` (${item.detail})` : ""}
						</Text>
						<Text style={styles.time}>
							{t("admin.when")}: {formatDateTime(item.createdAt)}
						</Text>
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
	refreshButton: {
		alignSelf: "flex-end",
		backgroundColor: "#1f2430",
		borderRadius: 8,
		paddingHorizontal: 10,
		paddingVertical: 6,
		marginBottom: 8,
	},
	refreshText: { color: "#cdd5e4", fontSize: 12, fontWeight: "600" },
	error: { color: "#ff8a8a", fontSize: 12 },
});

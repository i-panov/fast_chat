import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "../../i18n/store.ts";
import { AdminAudit } from "./AdminAudit.tsx";
import { AdminBots } from "./AdminBots.tsx";
import { AdminChats } from "./AdminChats.tsx";
import { AdminFederation } from "./AdminFederation.tsx";
import { AdminUsers } from "./AdminUsers.tsx";

type Tab = "users" | "chats" | "bots" | "federation" | "audit";
const TABS: Tab[] = ["users", "chats", "bots", "federation", "audit"];

export function AdminScreen({
	token,
	userId,
	onBack,
}: {
	token: string;
	userId: string;
	onBack: () => void;
}) {
	const { t } = useI18n();
	const [tab, setTab] = useState<Tab>("users");
	return (
		<View style={styles.root}>
			<View style={styles.header}>
				<Pressable style={styles.backButton} onPress={onBack}>
					<Text style={styles.backText}>{t("‹ Profile")}</Text>
				</Pressable>
				<Text style={styles.title}>{t("Admin")}</Text>
			</View>
			<View style={styles.tabs}>
				{TABS.map((item) => (
					<Pressable
						key={item}
						style={[styles.tab, tab === item && styles.tabActive]}
						onPress={() => setTab(item)}
					>
						<Text style={styles.tabText}>{t(item)}</Text>
					</Pressable>
				))}
			</View>
			<View style={styles.body}>
				{tab === "users" ? <AdminUsers token={token} userId={userId} /> : null}
				{tab === "chats" ? <AdminChats token={token} /> : null}
				{tab === "bots" ? <AdminBots token={token} /> : null}
				{tab === "federation" ? <AdminFederation token={token} /> : null}
				{tab === "audit" ? <AdminAudit token={token} /> : null}
			</View>
		</View>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: "#0f1115" },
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
	tabs: { flexDirection: "row", flexWrap: "wrap", gap: 6, padding: 10 },
	tab: {
		backgroundColor: "#1a1d24",
		borderRadius: 8,
		paddingHorizontal: 10,
		paddingVertical: 6,
	},
	tabActive: { backgroundColor: "#2b4f8b" },
	tabText: { color: "#f4f6fb", fontSize: 12, fontWeight: "600" },
	body: { flex: 1 },
});

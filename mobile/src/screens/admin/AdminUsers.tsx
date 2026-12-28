import { adminListUsers, adminPatchUser } from "@fastchat/shared/api";
import type { AdminUser } from "@fastchat/shared/api/admin";
import { useCallback, useEffect, useState } from "react";
import {
	ActivityIndicator,
	Alert,
	FlatList,
	Pressable,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { useI18n } from "../../i18n/store.ts";

export function AdminUsers({
	token,
	userId,
}: {
	token: string;
	userId: string;
}) {
	const { t } = useI18n();
	const [query, setQuery] = useState("");
	const [users, setUsers] = useState<AdminUser[]>([]);
	const [total, setTotal] = useState(0);
	const [loading, setLoading] = useState(true);
	const [loadingMore, setLoadingMore] = useState(false);
	const [busyId, setBusyId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const page = await adminListUsers(token, query.trim(), 0);
			setUsers(page.users);
			setTotal(page.total);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("Could not load users"));
		} finally {
			setLoading(false);
		}
	}, [query, t, token]);

	useEffect(() => {
		const timer = setTimeout(() => {
			void load();
		}, 250);
		return () => clearTimeout(timer);
	}, [load]);

	async function loadMore(): Promise<void> {
		if (loadingMore || users.length >= total) return;
		setLoadingMore(true);
		setError(null);
		try {
			const page = await adminListUsers(token, query.trim(), users.length);
			setUsers((current) => [...current, ...page.users]);
			setTotal(page.total);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("Could not load users"));
		} finally {
			setLoadingMore(false);
		}
	}

	async function patch(
		user: AdminUser,
		patchInput: { isAdmin?: boolean; banned?: boolean },
	): Promise<void> {
		if (busyId !== null) return;
		setBusyId(user.id);
		setError(null);
		try {
			await adminPatchUser(token, user.id, patchInput);
			setUsers((current) =>
				current.map((item) =>
					item.id === user.id ? { ...item, ...patchInput } : item,
				),
			);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("Update failed"));
		} finally {
			setBusyId(null);
		}
	}

	return (
		<View style={styles.root}>
			<TextInput
				style={styles.input}
				placeholder={t("Search users…")}
				placeholderTextColor="#6b7280"
				value={query}
				onChangeText={setQuery}
			/>
			{loading ? <ActivityIndicator color="#7aa2ff" /> : null}
			{error !== null ? <Text style={styles.error}>{error}</Text> : null}
			<FlatList
				data={users}
				keyExtractor={(item) => item.id}
				contentContainerStyle={styles.list}
				ListFooterComponent={
					users.length < total ? (
						<Pressable
							testID="admin-users-more"
							style={styles.button}
							disabled={loadingMore}
							onPress={() => {
								void loadMore();
							}}
						>
							<Text style={styles.buttonText}>
								{loadingMore ? t("Loading…") : t("Load more")}
							</Text>
						</Pressable>
					) : undefined
				}
				renderItem={({ item }) => (
					<View style={styles.row}>
						<Text style={styles.name}>
							{item.displayName ?? item.username}
							{item.isAdmin ? ` ${t("(admin)")}` : ""}
							{item.banned ? ` ${t("(banned)")}` : ""}
						</Text>
						<Text style={styles.meta}>
							{item.id} · {item.email}
						</Text>
						<View style={styles.actions}>
							<Pressable
								style={[
									styles.button,
									item.id === userId || item.isBot === true
										? styles.buttonDisabled
										: null,
								]}
								disabled={
									busyId !== null || item.id === userId || item.isBot === true
								}
								onPress={() => {
									Alert.alert(
										item.isAdmin
											? t("admin.revokeAdminConfirm")
											: t("admin.grantAdminConfirm"),
										undefined,
										[
											{ text: t("Cancel"), style: "cancel" },
											{
												text: t("admin.confirm"),
												style: item.isAdmin ? "destructive" : "default",
												onPress: () => {
													void patch(item, { isAdmin: !item.isAdmin });
												},
											},
										],
									);
								}}
							>
								<Text style={styles.buttonText}>
									{item.isAdmin ? t("Demote") : t("Make admin")}
								</Text>
							</Pressable>
							<Pressable
								style={[
									styles.button,
									item.id === userId || item.isBot === true
										? styles.buttonDisabled
										: null,
								]}
								disabled={
									busyId !== null || item.id === userId || item.isBot === true
								}
								onPress={() => {
									Alert.alert(
										item.banned
											? t("admin.unbanConfirm")
											: t("admin.banConfirm"),
										undefined,
										[
											{ text: t("Cancel"), style: "cancel" },
											{
												text: t("admin.confirm"),
												style: item.banned ? "default" : "destructive",
												onPress: () => {
													void patch(item, { banned: !item.banned });
												},
											},
										],
									);
								}}
							>
								<Text style={styles.removeText}>
									{item.banned ? t("Unban") : t("Ban")}
								</Text>
							</Pressable>
						</View>
					</View>
				)}
			/>
		</View>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, gap: 8, padding: 12 },
	input: {
		backgroundColor: "#1a1d24",
		color: "#f4f6fb",
		borderRadius: 10,
		paddingHorizontal: 12,
		paddingVertical: 10,
		fontSize: 14,
	},
	list: { gap: 8, paddingBottom: 20 },
	row: {
		backgroundColor: "#1a1d24",
		borderRadius: 12,
		padding: 12,
		gap: 4,
	},
	name: { color: "#f4f6fb", fontSize: 14, fontWeight: "600" },
	meta: { color: "#8f98ab", fontSize: 11 },
	actions: { flexDirection: "row", gap: 6, marginTop: 4 },
	button: {
		backgroundColor: "#1f2430",
		borderRadius: 8,
		paddingHorizontal: 9,
		paddingVertical: 6,
	},
	buttonDisabled: { opacity: 0.4 },
	buttonText: { color: "#cdd5e4", fontSize: 12, fontWeight: "600" },
	removeText: { color: "#ff8a8a", fontSize: 12, fontWeight: "600" },
	error: { color: "#ff8a8a", fontSize: 12 },
});

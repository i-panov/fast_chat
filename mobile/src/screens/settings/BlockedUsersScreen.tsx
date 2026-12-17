import {
	blockUser,
	getBlockedUsers,
	searchUsers,
	unblockUser,
} from "@fastchat/shared/api";
import type { BlockedUser, User } from "@fastchat/shared/types/api";
import { useCallback, useEffect, useState } from "react";
import {
	ActivityIndicator,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { useI18n } from "../../i18n/store.ts";
import { KeyboardScreen } from "../common/KeyboardScreen.tsx";

interface BlockedUsersScreenProps {
	token: string;
	userId: string;
	onBack: () => void;
}

export function BlockedUsersScreen({
	token,
	userId,
	onBack,
}: BlockedUsersScreenProps) {
	const { t } = useI18n();
	const [blocked, setBlocked] = useState<BlockedUser[]>([]);
	const [query, setQuery] = useState("");
	const [results, setResults] = useState<User[]>([]);
	const [loading, setLoading] = useState(true);
	const [busyId, setBusyId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const response = await getBlockedUsers(token);
			setBlocked(response.users);
		} catch (err) {
			setError(
				err instanceof Error ? err.message : t("Could not load blocked"),
			);
		} finally {
			setLoading(false);
		}
	}, [t, token]);

	useEffect(() => {
		void load();
	}, [load]);

	useEffect(() => {
		const trimmed = query.trim();
		if (trimmed.length < 1) {
			setResults([]);
			return;
		}
		let alive = true;
		const timer = setTimeout(() => {
			void searchUsers(token, trimmed)
				.then((response) => {
					if (!alive) return;
					const blockedIds = new Set(blocked.map((item) => item.id));
					setResults(
						response.users.filter(
							(user) => user.id !== userId && !blockedIds.has(user.id),
						),
					);
				})
				.catch(() => {
					if (alive) setResults([]);
				});
		}, 250);
		return () => {
			alive = false;
			clearTimeout(timer);
		};
	}, [blocked, query, token, userId]);

	async function run(
		id: string,
		action: () => Promise<BlockedUser[]>,
	): Promise<void> {
		if (busyId !== null) return;
		setBusyId(id);
		setError(null);
		try {
			setBlocked(await action());
			setQuery("");
			setResults([]);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("Request failed"));
		} finally {
			setBusyId(null);
		}
	}

	return (
		<KeyboardScreen>
			<ScrollView
				style={styles.root}
				contentContainerStyle={styles.content}
				keyboardShouldPersistTaps="handled"
			>
				<View style={styles.header}>
					<Pressable style={styles.backButton} onPress={onBack}>
						<Text style={styles.backText}>{t("‹ Profile")}</Text>
					</Pressable>
					<Text style={styles.title}>{t("Blocked users")}</Text>
				</View>
				<View style={styles.card}>
					<Text style={styles.cardTitle}>{t("Block a user")}</Text>
					<TextInput
						style={styles.input}
						placeholder={t("Search users by nick or email…")}
						placeholderTextColor="#6b7280"
						autoCapitalize="none"
						value={query}
						onChangeText={setQuery}
						editable={busyId === null}
					/>
					{results.map((user) => (
						<View key={user.id} style={styles.row}>
							<View style={styles.rowBody}>
								<Text style={styles.name}>{user.displayName ?? user.nick}</Text>
								<Text style={styles.meta}>{user.id}</Text>
							</View>
							<Pressable
								style={styles.smallButton}
								disabled={busyId !== null}
								onPress={() => {
									void run(
										user.id,
										async () => (await blockUser(token, user.id)).users,
									);
								}}
							>
								<Text style={styles.removeText}>{t("Block")}</Text>
							</Pressable>
						</View>
					))}
				</View>
				<View style={styles.card}>
					<Text style={styles.cardTitle}>
						{t("Blocked ({{count}})", { count: blocked.length })}
					</Text>
					{loading ? (
						<ActivityIndicator color="#7aa2ff" />
					) : blocked.length === 0 ? (
						<Text style={styles.meta}>{t("No blocked users.")}</Text>
					) : (
						blocked.map((user) => (
							<View key={user.id} style={styles.row}>
								<View style={styles.rowBody}>
									<Text style={styles.name}>{user.nick}</Text>
									<Text style={styles.meta}>{user.id}</Text>
								</View>
								<Pressable
									style={styles.smallButton}
									disabled={busyId !== null}
									onPress={() => {
										void run(
											user.id,
											async () => (await unblockUser(token, user.id)).users,
										);
									}}
								>
									<Text style={styles.unblockText}>{t("Unblock")}</Text>
								</Pressable>
							</View>
						))
					)}
					{error !== null ? <Text style={styles.error}>{error}</Text> : null}
				</View>
			</ScrollView>
		</KeyboardScreen>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: "#0f1115" },
	content: { paddingBottom: 30, gap: 12 },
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
	card: {
		marginHorizontal: 12,
		backgroundColor: "#1a1d24",
		borderRadius: 14,
		padding: 16,
		gap: 10,
	},
	cardTitle: { color: "#f4f6fb", fontSize: 16, fontWeight: "700" },
	input: {
		backgroundColor: "#11141a",
		color: "#f4f6fb",
		borderRadius: 10,
		paddingHorizontal: 14,
		paddingVertical: 11,
		fontSize: 15,
	},
	row: {
		flexDirection: "row",
		alignItems: "center",
		gap: 10,
		paddingVertical: 6,
		borderBottomWidth: 1,
		borderBottomColor: "#222632",
	},
	rowBody: { flex: 1, gap: 2 },
	name: { color: "#f4f6fb", fontSize: 14, fontWeight: "600" },
	meta: { color: "#8f98ab", fontSize: 12 },
	smallButton: {
		backgroundColor: "#1f2430",
		borderRadius: 8,
		paddingHorizontal: 9,
		paddingVertical: 6,
	},
	removeText: { color: "#ff8a8a", fontSize: 12, fontWeight: "600" },
	unblockText: { color: "#8fd19e", fontSize: 12, fontWeight: "600" },
	error: { color: "#ff8a8a", fontSize: 13 },
});

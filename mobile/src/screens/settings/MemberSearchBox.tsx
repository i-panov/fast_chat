import { useState } from "react";
import {
	ActivityIndicator,
	Pressable,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { useUserSearch } from "../../app/hooks/useUserSearch.ts";
import { useI18n } from "../../i18n/store.ts";

export function MemberSearchBox({
	token,
	userId,
	existingIds,
	busy,
	placeholder,
	allowBots = true,
	onPick,
}: {
	token: string;
	userId: string;
	existingIds: string[];
	busy: boolean;
	placeholder: string;
	allowBots?: boolean;
	onPick: (id: string) => void;
}) {
	const { t } = useI18n();
	const [query, setQuery] = useState("");
	const { users, status } = useUserSearch({
		token,
		query,
		excludeUserId: userId,
	});
	const candidates = users.filter(
		(user) =>
			(allowBots || user.isBot !== true) && !existingIds.includes(user.id),
	);
	return (
		<View testID="member-search-box" style={styles.addBox}>
			<TextInput
				style={styles.input}
				placeholder={placeholder}
				placeholderTextColor="#6b7280"
				autoCapitalize="none"
				value={query}
				onChangeText={setQuery}
				editable={!busy}
			/>
			{status === "loading" ? (
				<ActivityIndicator style={styles.loader} color="#7aa2ff" />
			) : null}
			{status === "error" ? (
				<Text style={styles.error}>{t("User search failed.")}</Text>
			) : null}
			{candidates.map((user) => (
				<Pressable
					key={user.id}
					style={styles.candidateRow}
					disabled={busy}
					onPress={() => {
						setQuery("");
						onPick(user.id);
					}}
				>
					<View style={styles.info}>
						<Text style={styles.name}>{user.displayName ?? user.nick}</Text>
						<Text style={styles.meta}>
							{user.id}
							{user.isBot === true ? t(" · bot") : ""}
						</Text>
					</View>
					<Text style={styles.addText}>{t("Add")}</Text>
				</Pressable>
			))}
		</View>
	);
}

const styles = StyleSheet.create({
	addBox: { gap: 8 },
	input: {
		backgroundColor: "#11141a",
		color: "#f4f6fb",
		borderRadius: 10,
		paddingHorizontal: 14,
		paddingVertical: 11,
		fontSize: 15,
	},
	candidateRow: {
		flexDirection: "row",
		alignItems: "center",
		gap: 10,
		paddingVertical: 8,
		borderBottomWidth: 1,
		borderBottomColor: "#222632",
	},
	info: { flex: 1, gap: 2 },
	name: { color: "#f4f6fb", fontSize: 14, fontWeight: "600" },
	meta: { color: "#8f98ab", fontSize: 12 },
	addText: { color: "#9fc0ff", fontSize: 13, fontWeight: "600" },
	loader: { marginTop: 4 },
	error: { color: "#ff8a8a", fontSize: 13 },
});

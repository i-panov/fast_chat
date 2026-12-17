import type { Chat } from "@fastchat/shared/types/api";
import {
	ActivityIndicator,
	FlatList,
	Pressable,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { stripControlChars } from "../../app/formValidation.ts";
import { useNewChatFlow } from "../../app/hooks/useNewChatFlow.ts";
import { useI18n } from "../../i18n/store.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";
import {
	ChannelComposer,
	GroupComposer,
	ModeTabs,
	UserRow,
} from "./NewChatForms.tsx";

interface NewChatScreenProps {
	platform: MobilePlatform;
	token: string;
	userId: string;
	onBack: () => void;
	onOpenChat: (chat: Chat) => void;
}

export function NewChatScreen({
	platform,
	token,
	userId,
	onBack,
	onOpenChat,
}: NewChatScreenProps) {
	const { t } = useI18n();
	const flow = useNewChatFlow({ platform, token, userId, onOpenChat });
	return (
		<View style={styles.root}>
			<View style={styles.header}>
				<Pressable style={styles.backButton} onPress={onBack}>
					<Text style={styles.backText}>{t("‹ Chats")}</Text>
				</Pressable>
				<Text style={styles.title}>{t("New chat")}</Text>
			</View>
			<ModeTabs mode={flow.mode} onChange={flow.setMode} />
			{flow.mode === "group" ? (
				<GroupComposer
					groupName={flow.groupName}
					picked={flow.picked}
					busy={flow.busyKey === "create-group"}
					onNameChange={(next) => flow.setGroupName(stripControlChars(next))}
					onUnpick={(id) =>
						flow.setPicked((current) =>
							current.filter((item) => item.id !== id),
						)
					}
					onCreate={() => {
						void flow.createGroup();
					}}
				/>
			) : null}
			{flow.mode === "channel" ? (
				<ChannelComposer
					draft={flow.channel}
					busy={flow.busyKey === "create-channel"}
					onChange={flow.setChannel}
					onCreate={() => {
						void flow.createChannel();
					}}
				/>
			) : null}
			{flow.mode !== "channel" ? (
				<View style={styles.searchRow}>
					<TextInput
						style={styles.input}
						placeholder={
							flow.mode === "private"
								? t("Search people by nick or email…")
								: t("Add members by nick or email…")
						}
						placeholderTextColor="#6b7280"
						autoCapitalize="none"
						value={flow.query}
						onChangeText={flow.setQuery}
						editable={flow.busyKey === null}
					/>
				</View>
			) : null}
			{flow.status === "loading" ? (
				<ActivityIndicator style={styles.loader} color="#7aa2ff" />
			) : null}
			{flow.status === "error" ? (
				<Text style={styles.error}>{t("User search failed.")}</Text>
			) : null}
			{flow.error !== null ? (
				<Text style={styles.error}>{flow.error}</Text>
			) : null}
			{flow.notice !== null ? (
				<Text style={styles.notice}>{flow.notice}</Text>
			) : null}
			{flow.mode !== "channel" ? (
				<FlatList
					data={flow.visibleUsers}
					keyExtractor={(user) => user.id}
					contentContainerStyle={styles.list}
					ListEmptyComponent={
						flow.status === "idle" && flow.query.trim() !== "" ? (
							<Text style={styles.hint}>{t("No users found.")}</Text>
						) : undefined
					}
					renderItem={({ item }) => (
						<UserRow
							user={item}
							mode={flow.mode}
							busy={flow.busyKey === item.id}
							onPress={() => flow.selectUser(item)}
						/>
					)}
				/>
			) : null}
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
	searchRow: { padding: 12 },
	input: {
		backgroundColor: "#1a1d24",
		color: "#f4f6fb",
		borderRadius: 12,
		paddingHorizontal: 12,
		paddingVertical: 10,
		fontSize: 15,
	},
	loader: { marginTop: 12 },
	hint: { color: "#8f98ab", textAlign: "center", marginTop: 20 },
	error: { color: "#ff8a8a", textAlign: "center", marginTop: 8 },
	notice: { color: "#8fd19e", textAlign: "center", marginTop: 8 },
	list: { paddingHorizontal: 12, paddingBottom: 20, gap: 8 },
});

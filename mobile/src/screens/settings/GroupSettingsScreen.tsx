import type { Chat, MemberInfo } from "@fastchat/shared/types/api";
import {
	ActivityIndicator,
	Alert,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import {
	stripControlChars,
	validateGroupName,
} from "../../app/formValidation.ts";
import { useMobileGroupSettings } from "../../app/settings/useMobileGroupSettings.ts";
import { useI18n } from "../../i18n/store.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { KeyboardScreen } from "../common/KeyboardScreen.tsx";
import { MobileAvatar } from "../common/MobileAvatar.tsx";
import { MemberSearchBox } from "./MemberSearchBox.tsx";

interface GroupSettingsScreenProps {
	platform: MobilePlatform;
	chat: Chat;
	token: string;
	userId: string;
	onBack: () => void;
	onRemoved: () => void;
	onChatUpdated?: (chat: Chat) => void;
}

function MemberRow({
	member,
	canRemove,
	busy,
	onRemove,
}: {
	member: MemberInfo;
	canRemove: boolean;
	busy: boolean;
	onRemove: () => void;
}) {
	const { t } = useI18n();
	return (
		<View style={styles.memberRow}>
			<View style={styles.memberInfo}>
				<Text style={styles.memberName}>
					{member.displayName ?? member.nick}
					{member.role === "owner" ? ` ${t("(owner)")}` : ""}
				</Text>
				<Text style={styles.meta}>{member.id}</Text>
			</View>
			{canRemove ? (
				<Pressable
					style={styles.smallButton}
					disabled={busy}
					onPress={onRemove}
				>
					<Text style={styles.removeText}>{t("Remove")}</Text>
				</Pressable>
			) : null}
		</View>
	);
}

// eslint-disable-next-line max-lines-per-function -- screen composes multiple sections and callbacks.
export function GroupSettingsScreen({
	platform,
	chat,
	token,
	userId,
	onBack,
	onRemoved,
	onChatUpdated,
}: GroupSettingsScreenProps) {
	const { t } = useI18n();
	const settings = useMobileGroupSettings({
		platform,
		chat,
		token,
		userId,
		onRemoved,
		onChatUpdated,
	});
	const { chatData } = settings;
	const name = settings.nameDraft ?? chatData.name;
	const isOwner = chatData.ownerId === userId || chatData.myRole === "owner";

	function saveName(): void {
		const validationError = validateGroupName(name);
		if (validationError !== null) return;
		void settings.rename(name.trim());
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
						<Text style={styles.backText}>{t("‹ Chat")}</Text>
					</Pressable>
					<Text style={styles.title}>{t("Group settings")}</Text>
				</View>

				<View style={styles.card}>
					<View style={styles.avatarRow}>
						<MobileAvatar
							avatarUrl={chatData.avatarUrl}
							token={token}
							label={chatData.name}
							size={64}
						/>
						{isOwner ? (
							<Pressable
								testID="group-upload-avatar"
								style={styles.secondaryButton}
								disabled={settings.busy !== null}
								onPress={() => {
									void settings.uploadAvatar();
								}}
							>
								<Text style={styles.secondaryButtonText}>
									{settings.busy === "avatar"
										? t("Uploading…")
										: t("Upload avatar")}
								</Text>
							</Pressable>
						) : null}
					</View>
					<Text style={styles.cardTitle}>{t("Name")}</Text>
					{isOwner ? (
						<>
							<TextInput
								style={styles.input}
								placeholder={t("Group name")}
								placeholderTextColor="#6b7280"
								value={name}
								onChangeText={(next) =>
									settings.setNameDraft(stripControlChars(next))
								}
								editable={settings.busy === null}
							/>
							<Pressable
								testID="group-save-name"
								style={styles.primaryButton}
								disabled={
									settings.busy !== null || validateGroupName(name) !== null
								}
								onPress={saveName}
							>
								{settings.busy === "rename" ? (
									<ActivityIndicator color="#fff" />
								) : (
									<Text style={styles.primaryButtonText}>{t("Save name")}</Text>
								)}
							</Pressable>
						</>
					) : (
						<Text style={styles.cardTitle}>{chatData.name}</Text>
					)}
				</View>

				<View style={styles.card}>
					<Text style={styles.cardTitle}>
						{t("Members ({{count}})", { count: chatData.members.length })}
					</Text>
					{chatData.members.map((member) => (
						<MemberRow
							key={member.id}
							member={member}
							canRemove={
								member.id !== userId &&
								isOwner &&
								member.id !== chatData.ownerId
							}
							busy={settings.busy !== null}
							onRemove={() => {
								Alert.alert(
									t("Remove member?"),
									t("chat.removeMemberConfirm", { nick: member.nick }),
									[
										{ text: t("Cancel"), style: "cancel" },
										{
											text: t("Remove"),
											style: "destructive",
											onPress: () => {
												void settings.removeMember(member.id);
											},
										},
									],
								);
							}}
						/>
					))}
					{isOwner ? (
						<MemberSearchBox
							token={token}
							userId={userId}
							existingIds={chatData.members.map((member) => member.id)}
							busy={settings.busy !== null}
							placeholder={t("Add member by nick or email…")}
							allowBots={false}
							onPick={(id) => {
								void settings.addMember(id);
							}}
						/>
					) : null}
				</View>

				{settings.error !== null || settings.notice !== null ? (
					<View style={styles.card}>
						{settings.error !== null ? (
							<Text style={styles.error}>{settings.error}</Text>
						) : null}
						{settings.notice !== null ? (
							<Text style={styles.notice}>{settings.notice}</Text>
						) : null}
					</View>
				) : null}
				<View style={styles.card}>
					<Pressable
						style={styles.secondaryButton}
						disabled={settings.busy !== null}
						onPress={() => {
							Alert.alert(
								t("Leave group?"),
								t("chat.leaveGroupConfirmName", { name: chatData.name }),
								[
									{ text: t("Cancel"), style: "cancel" },
									{
										text: t("Leave group"),
										style: "destructive",
										onPress: () => {
											void settings.removeMember(userId);
										},
									},
								],
							);
						}}
					>
						<Text style={styles.secondaryButtonText}>{t("Leave group")}</Text>
					</Pressable>
				</View>
				{isOwner ? (
					<View style={styles.card}>
						<Pressable
							testID="group-delete"
							style={styles.dangerButton}
							disabled={settings.busy !== null}
							onPress={() => {
								Alert.alert(
									t("Delete group?"),
									t("chat.deleteGroupConfirmName", { name: chatData.name }),
									[
										{ text: t("Cancel"), style: "cancel" },
										{
											text: t("Delete group"),
											style: "destructive",
											onPress: () => {
												void settings.deleteGroup();
											},
										},
									],
								);
							}}
						>
							<Text style={styles.dangerButtonText}>{t("Delete group")}</Text>
						</Pressable>
					</View>
				) : null}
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
	avatarRow: { flexDirection: "row", alignItems: "center", gap: 12 },
	meta: { color: "#8f98ab", fontSize: 12 },
	input: {
		backgroundColor: "#11141a",
		color: "#f4f6fb",
		borderRadius: 10,
		paddingHorizontal: 14,
		paddingVertical: 11,
		fontSize: 15,
	},
	primaryButton: {
		backgroundColor: "#3b82f6",
		borderRadius: 10,
		paddingVertical: 12,
		alignItems: "center",
	},
	primaryButtonText: { color: "#fff", fontSize: 15, fontWeight: "600" },
	secondaryButton: {
		backgroundColor: "#1f2430",
		borderRadius: 10,
		paddingVertical: 11,
		alignItems: "center",
	},
	secondaryButtonText: { color: "#cdd5e4", fontSize: 14, fontWeight: "600" },
	dangerButton: {
		borderRadius: 10,
		paddingVertical: 11,
		alignItems: "center",
		borderWidth: 1,
		borderColor: "#6b2b2b",
	},
	dangerButtonText: { color: "#ff8a8a", fontSize: 14, fontWeight: "600" },
	memberRow: {
		flexDirection: "row",
		alignItems: "center",
		gap: 10,
		paddingVertical: 6,
		borderBottomWidth: 1,
		borderBottomColor: "#222632",
	},
	memberInfo: { flex: 1, gap: 2 },
	memberName: { color: "#f4f6fb", fontSize: 14, fontWeight: "600" },
	smallButton: {
		backgroundColor: "#1f2430",
		borderRadius: 8,
		paddingHorizontal: 9,
		paddingVertical: 6,
	},
	removeText: { color: "#ff8a8a", fontSize: 12, fontWeight: "600" },
	addBox: { gap: 8 },
	candidateRow: {
		flexDirection: "row",
		alignItems: "center",
		gap: 10,
		paddingVertical: 8,
		borderBottomWidth: 1,
		borderBottomColor: "#222632",
	},
	addText: { color: "#9fc0ff", fontSize: 13, fontWeight: "600" },
	loader: { marginTop: 4 },
	error: { color: "#ff8a8a", fontSize: 13 },
	notice: { color: "#8fd19e", fontSize: 13 },
});

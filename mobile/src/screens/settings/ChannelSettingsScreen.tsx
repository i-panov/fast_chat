/* eslint-disable max-lines, max-lines-per-function -- channel settings screen owns profile, members, invites and danger actions. */
import { apiUrl } from "@fastchat/shared/api/runtime";
import type { Chat, MemberInfo } from "@fastchat/shared/types/api";
import { useState } from "react";
import {
	Alert,
	Pressable,
	ScrollView,
	Share,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { stripControlChars } from "../../app/formValidation.ts";
import { useMobileChannelSettings } from "../../app/settings/useMobileChannelSettings.ts";
import { useI18n } from "../../i18n/store.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { KeyboardScreen } from "../common/KeyboardScreen.tsx";
import { MobileAvatar } from "../common/MobileAvatar.tsx";
import { MemberSearchBox } from "./MemberSearchBox.tsx";

interface ChannelSettingsScreenProps {
	platform: MobilePlatform;
	chat: Chat;
	token: string;
	userId: string;
	onBack: () => void;
	onRemoved: () => void;
	onChatUpdated?: (chat: Chat) => void;
}

function inviteLink(inviteToken: string): string {
	return apiUrl(`/join/${inviteToken}`);
}

function ChannelProfileCard({
	chatData,
	canManage,
	name,
	description,
	handle,
	busy,
	onName,
	onDescription,
	onHandle,
	onSave,
}: {
	chatData: Chat;
	canManage: boolean;
	name: string;
	description: string;
	handle: string;
	busy: boolean;
	onName: (value: string) => void;
	onDescription: (value: string) => void;
	onHandle: (value: string) => void;
	onSave: () => void;
}) {
	const { t } = useI18n();
	if (!canManage) {
		return (
			<View style={styles.card}>
				<Text style={styles.cardTitle}>{chatData.name}</Text>
				<Text style={styles.meta}>{chatData.description}</Text>
			</View>
		);
	}
	return (
		<View style={styles.card}>
			<Text style={styles.cardTitle}>{t("Channel")}</Text>
			<TextInput
				style={styles.input}
				placeholder={t("Channel name")}
				placeholderTextColor="#6b7280"
				value={name}
				onChangeText={onName}
				editable={!busy}
			/>
			<TextInput
				style={styles.input}
				placeholder={t("Description")}
				placeholderTextColor="#6b7280"
				value={description}
				onChangeText={onDescription}
				editable={!busy}
			/>
			{chatData.encryptionMode === "server" ? (
				<TextInput
					style={styles.input}
					placeholder={t("Handle")}
					placeholderTextColor="#6b7280"
					autoCapitalize="none"
					value={handle}
					onChangeText={onHandle}
					editable={!busy}
				/>
			) : null}
			<Pressable style={styles.primaryButton} disabled={busy} onPress={onSave}>
				<Text style={styles.primaryButtonText}>{t("Save channel")}</Text>
			</Pressable>
		</View>
	);
}

function ChannelMemberRow({
	member,
	ownerId,
	isOwner,
	isAdmin,
	userId,
	busy,
	onToggleRole,
	onRemove,
}: {
	member: MemberInfo;
	ownerId: string;
	isOwner: boolean;
	isAdmin: boolean;
	userId: string;
	busy: boolean;
	onToggleRole: (promote: boolean) => void;
	onRemove: () => void;
}) {
	const { t } = useI18n();
	const memberIsOwner = member.id === ownerId;
	const memberIsAdmin =
		memberIsOwner || member.role === "admin" || member.role === "owner";
	return (
		<View style={styles.memberRow}>
			<View style={styles.memberInfo}>
				<Text style={styles.memberName}>
					{member.displayName ?? member.nick}
					{memberIsOwner
						? ` ${t("(owner)")}`
						: memberIsAdmin
							? ` ${t("(admin)")}`
							: ""}
				</Text>
				<Text style={styles.meta}>{member.id}</Text>
			</View>
			<View style={styles.memberActions}>
				{isOwner && !memberIsOwner ? (
					<Pressable
						style={styles.smallButton}
						disabled={busy}
						onPress={() => onToggleRole(!memberIsAdmin)}
					>
						<Text style={styles.smallButtonText}>
							{memberIsAdmin ? t("Demote") : t("Promote")}
						</Text>
					</Pressable>
				) : null}
				{isAdmin && !memberIsOwner && member.id !== userId ? (
					<Pressable
						style={styles.smallButton}
						disabled={busy}
						onPress={onRemove}
					>
						<Text style={styles.removeText}>{t("Remove")}</Text>
					</Pressable>
				) : null}
			</View>
		</View>
	);
}

export function ChannelSettingsScreen({
	platform,
	chat,
	token,
	userId,
	onBack,
	onRemoved,
	onChatUpdated,
}: ChannelSettingsScreenProps) {
	const { t } = useI18n();
	const settings = useMobileChannelSettings({
		platform,
		chat,
		token,
		userId,
		onRemoved,
		onChatUpdated,
	});
	const { chatData } = settings;
	const [name, setName] = useState(chatData.name);
	const [description, setDescription] = useState(chatData.description ?? "");
	const [handle, setHandle] = useState(chatData.username ?? "");
	const isOwner = chatData.ownerId === userId;
	const isAdmin =
		chatData.myRole === "admin" || chatData.myRole === "owner" || isOwner;

	function save(): void {
		void settings.saveProfile({ name, description, handle });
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
					<Text style={styles.title}>{t("Channel settings")}</Text>
				</View>

				<ChannelProfileCard
					chatData={chatData}
					canManage={settings.canManage}
					name={name}
					description={description}
					handle={handle}
					busy={settings.busy !== null}
					onName={(next) => setName(stripControlChars(next))}
					onDescription={(next) => setDescription(stripControlChars(next))}
					onHandle={(next) => setHandle(stripControlChars(next))}
					onSave={save}
				/>

				<View style={styles.card}>
					<View style={styles.avatarRow}>
						<MobileAvatar
							avatarUrl={chatData.avatarUrl}
							token={token}
							label={chatData.name}
							size={64}
						/>
						{settings.canManage ? (
							<Pressable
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
					<Text style={styles.cardTitle}>{t("Channel ID")}</Text>
					<Text style={styles.mono}>{chatData.id}</Text>
				</View>

				<View style={styles.card}>
					<Text style={styles.cardTitle}>
						{t("Members ({{count}})", { count: chatData.members.length })}
					</Text>
					{chatData.members.map((member) => (
						<ChannelMemberRow
							key={member.id}
							member={member}
							ownerId={chatData.ownerId}
							isOwner={isOwner}
							isAdmin={isAdmin}
							userId={userId}
							busy={settings.busy !== null}
							onToggleRole={(promote) => {
								void settings.toggleRole(member.id, promote);
							}}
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
					{settings.canManage ? (
						<MemberSearchBox
							token={token}
							userId={userId}
							existingIds={chatData.members.map((member) => member.id)}
							busy={settings.busy !== null}
							placeholder={t("Add member or bot admin…")}
							onPick={(id) => {
								void settings.addMember(id);
							}}
						/>
					) : null}
				</View>

				{settings.canManage ? (
					<View style={styles.card}>
						<Text style={styles.cardTitle}>{t("Invites")}</Text>
						<Pressable
							style={styles.secondaryButton}
							disabled={settings.busy !== null}
							onPress={() => {
								void settings.createInviteLink();
							}}
						>
							<Text style={styles.secondaryButtonText}>
								{t("Create invite link")}
							</Text>
						</Pressable>
						{settings.invites.map((invite) => (
							<View key={invite.token} style={styles.inviteRow}>
								<Text style={styles.mono} numberOfLines={1}>
									{inviteLink(invite.token)}
								</Text>
								<View style={styles.memberActions}>
									<Pressable
										style={styles.smallButton}
										onPress={() => {
											void Share.share({
												message: inviteLink(invite.token),
											});
										}}
									>
										<Text style={styles.smallButtonText}>{t("Share")}</Text>
									</Pressable>
									<Pressable
										style={styles.smallButton}
										disabled={settings.busy !== null}
										onPress={() => {
											Alert.alert(
												t("Revoke invite link?"),
												t("The invite link will stop working."),
												[
													{ text: t("Cancel"), style: "cancel" },
													{
														text: t("Revoke"),
														style: "destructive",
														onPress: () => {
															void settings.revokeInviteLink(invite.token);
														},
													},
												],
											);
										}}
									>
										<Text style={styles.removeText}>{t("Revoke")}</Text>
									</Pressable>
								</View>
							</View>
						))}
					</View>
				) : null}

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
				{!isOwner ? (
					<View style={styles.card}>
						<Pressable
							style={styles.secondaryButton}
							disabled={settings.busy !== null}
							onPress={() => {
								Alert.alert(
									t("Leave channel?"),
									t("You will stop receiving posts from this channel."),
									[
										{ text: t("Cancel"), style: "cancel" },
										{
											text: t("Leave channel"),
											style: "destructive",
											onPress: () => {
												void settings.removeMember(userId);
											},
										},
									],
								);
							}}
						>
							<Text style={styles.secondaryButtonText}>
								{t("Leave channel")}
							</Text>
						</Pressable>
					</View>
				) : (
					<View style={styles.card}>
						<Pressable
							style={styles.dangerButton}
							disabled={settings.busy !== null}
							onPress={() => {
								Alert.alert(
									t("Delete channel?"),
									t(
										"The channel and all its messages will be deleted for everyone.",
									),
									[
										{ text: t("Cancel"), style: "cancel" },
										{
											text: t("Delete channel"),
											style: "destructive",
											onPress: () => {
												void settings.deleteChannel();
											},
										},
									],
								);
							}}
						>
							<Text style={styles.dangerButtonText}>{t("Delete channel")}</Text>
						</Pressable>
					</View>
				)}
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
	mono: { color: "#cdd5e4", fontSize: 12 },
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
	memberActions: { flexDirection: "row", gap: 6 },
	smallButton: {
		backgroundColor: "#1f2430",
		borderRadius: 8,
		paddingHorizontal: 9,
		paddingVertical: 6,
	},
	smallButtonText: { color: "#cdd5e4", fontSize: 12, fontWeight: "600" },
	removeText: { color: "#ff8a8a", fontSize: 12, fontWeight: "600" },
	inviteRow: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		gap: 8,
		paddingVertical: 6,
		borderBottomWidth: 1,
		borderBottomColor: "#222632",
	},
	error: { color: "#ff8a8a", fontSize: 13 },
	notice: { color: "#8fd19e", fontSize: 13 },
});

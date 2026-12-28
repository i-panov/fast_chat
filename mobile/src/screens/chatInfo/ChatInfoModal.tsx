import { Ionicons } from "@expo/vector-icons";
import type { Chat, FileInfo, Message } from "@fastchat/shared/types/api";
import { collectChatInfo } from "@fastchat/shared/utils/chatInfo";
import { useMemo, useState } from "react";
import {
	Linking,
	Modal,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { useContactAliases } from "../../app/settings/useContactAliases.ts";
import { useI18n } from "../../i18n/store.ts";
import { colors, radii, spacing } from "../../platform/theme.ts";

const EMPTY_KEY = "chatInfo.empty";

type InfoTab = "files" | "videos" | "audios" | "locations" | "links" | "people";

interface Props {
	visible: boolean;
	onClose: () => void;
	chat: Chat;
	messages: Message[];
	userId: string;
	token?: string;
}

function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatWhen(iso: string): string {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function FileSection({
	items,
	empty,
	icon,
}: {
	items: Array<{
		messageId: string;
		createdAt: string;
		fromNick: string;
		file: FileInfo;
	}>;
	empty: string;
	icon: keyof typeof Ionicons.glyphMap;
}) {
	if (items.length === 0) return <Text style={styles.empty}>{empty}</Text>;
	return (
		<ScrollView style={styles.list}>
			{items.map((item) => (
				<View key={`${item.messageId}:${item.file.id}`} style={styles.row}>
					<Ionicons name={icon} size={20} color={colors.accent} />
					<View style={styles.rowBody}>
						<Text style={styles.rowTitle}>{item.file.originalName}</Text>
						<Text style={styles.rowMeta}>
							{item.fromNick} · {formatWhen(item.createdAt)} ·{" "}
							{formatSize(item.file.size)}
						</Text>
					</View>
				</View>
			))}
		</ScrollView>
	);
}

function AliasEditor({
	label,
	placeholder,
	value,
	hasAlias,
	saved,
	savedLabel,
	removeLabel,
	saveLabel,
	onChange,
	onSave,
	onRemove,
}: {
	label: string;
	placeholder: string;
	value: string;
	hasAlias: boolean;
	saved: boolean;
	savedLabel: string;
	removeLabel: string;
	saveLabel: string;
	onChange: (value: string) => void;
	onSave: () => void;
	onRemove: () => void;
}) {
	return (
		<View style={styles.aliasBox}>
			<Text style={styles.aliasLabel}>{label}</Text>
			<View style={styles.aliasRow}>
				<TextInput
					style={styles.aliasInput}
					placeholder={placeholder}
					value={value}
					onChangeText={onChange}
				/>
				<Pressable
					testID="chat-info-alias-save"
					style={styles.aliasButton}
					onPress={onSave}
				>
					<Text style={styles.aliasButtonText}>{saveLabel}</Text>
				</Pressable>
			</View>
			<View style={styles.aliasActions}>
				{hasAlias ? (
					<Pressable testID="chat-info-alias-remove" onPress={onRemove}>
						<Text style={styles.aliasRemove}>{removeLabel}</Text>
					</Pressable>
				) : null}
				{saved ? <Text style={styles.aliasSaved}>{savedLabel}</Text> : null}
			</View>
		</View>
	);
}

// eslint-disable-next-line max-lines-per-function -- one modal composes six tab panels and the alias editor; splitting each panel would duplicate tab state props.
export function ChatInfoModal({
	visible,
	onClose,
	chat,
	messages,
	userId,
	token,
}: Props) {
	const { t } = useI18n();
	const info = useMemo(() => collectChatInfo(messages), [messages]);
	const [tab, setTab] = useState<InfoTab>("files");
	const { aliases, setAlias, removeAlias } = useContactAliases(token);
	const [aliasDraft, setAliasDraft] = useState<string | null>(null);
	const [aliasSaved, setAliasSaved] = useState(false);
	if (!visible) return null;
	const isGroupLike = chat.type === "group" || chat.type === "channel";
	const peer = isGroupLike
		? undefined
		: chat.members.find((member) => member.id !== userId);
	const draft =
		aliasDraft ?? (peer === undefined ? "" : (aliases[peer.id] ?? ""));
	const tabs: Array<{ key: InfoTab; label: string }> = [
		{ key: "files", label: t("chatInfo.files") },
		{ key: "videos", label: t("chatInfo.videos") },
		{ key: "audios", label: t("chatInfo.audios") },
		{ key: "locations", label: t("chatInfo.locations") },
		{ key: "links", label: t("chatInfo.links") },
		{
			key: "people",
			label: isGroupLike ? t("chatInfo.members") : t("chatInfo.profile"),
		},
	];

	return (
		<Modal
			visible={visible}
			transparent
			animationType="fade"
			onRequestClose={onClose}
		>
			<View style={styles.backdrop}>
				<View testID="chat-info-modal" style={styles.card}>
					<View style={styles.header}>
						<Text style={styles.title}>{t("chat.info")}</Text>
						<Pressable
							testID="chat-info-close"
							style={styles.closeButton}
							hitSlop={8}
							accessibilityRole="button"
							accessibilityLabel={t("Close")}
							onPress={onClose}
						>
							<Ionicons name="close" size={18} color={colors.muted} />
						</Pressable>
					</View>
					<ScrollView
						horizontal
						showsHorizontalScrollIndicator={false}
						contentContainerStyle={styles.tabs}
					>
						{tabs.map((item) => (
							<Pressable
								key={item.key}
								testID={`chat-info-tab-${item.key}`}
								style={[styles.tab, tab === item.key ? styles.tabActive : null]}
								onPress={() => setTab(item.key)}
							>
								<Text
									style={[
										styles.tabText,
										tab === item.key ? styles.tabTextActive : null,
									]}
								>
									{item.label}
								</Text>
							</Pressable>
						))}
					</ScrollView>
					<View style={styles.content}>
						{tab === "files" ? (
							<FileSection
								items={info.files}
								empty={t(EMPTY_KEY)}
								icon="document-text-outline"
							/>
						) : null}
						{tab === "videos" ? (
							<FileSection
								items={info.videos}
								empty={t(EMPTY_KEY)}
								icon="videocam-outline"
							/>
						) : null}
						{tab === "audios" ? (
							<FileSection
								items={info.audios}
								empty={t(EMPTY_KEY)}
								icon="musical-notes-outline"
							/>
						) : null}
						{tab === "locations" ? (
							info.locations.length === 0 ? (
								<Text style={styles.empty}>{t(EMPTY_KEY)}</Text>
							) : (
								<ScrollView style={styles.list}>
									{info.locations.map((item) => (
										<Pressable
											key={item.messageId}
											style={styles.row}
											onPress={() => {
												void Linking.openURL(
													`https://www.openstreetmap.org/?mlat=${item.location.lat}&mlon=${item.location.lng}#map=14/${item.location.lat}/${item.location.lng}`,
												);
											}}
										>
											<Ionicons
												name="location-outline"
												size={20}
												color={colors.accent}
											/>
											<View style={styles.rowBody}>
												<Text style={styles.rowTitle}>
													{item.location.lat.toFixed(5)},{" "}
													{item.location.lng.toFixed(5)}
												</Text>
												<Text style={styles.rowMeta}>
													{item.fromNick} · {formatWhen(item.createdAt)} ·{" "}
													{t("chatInfo.openLocation")}
												</Text>
											</View>
										</Pressable>
									))}
								</ScrollView>
							)
						) : null}
						{tab === "links" ? (
							info.links.length === 0 ? (
								<Text style={styles.empty}>{t(EMPTY_KEY)}</Text>
							) : (
								<ScrollView style={styles.list}>
									{info.links.map((item) => (
										<Pressable
											key={`${item.messageId}:${item.url}`}
											style={styles.row}
											onPress={() => {
												void Linking.openURL(item.url);
											}}
										>
											<Ionicons
												name="link-outline"
												size={20}
												color={colors.accent}
											/>
											<View style={styles.rowBody}>
												<Text style={styles.rowTitle}>{item.url}</Text>
												<Text style={styles.rowMeta}>
													{item.fromNick} · {formatWhen(item.createdAt)}
												</Text>
											</View>
										</Pressable>
									))}
								</ScrollView>
							)
						) : null}
						{tab === "people" ? (
							<ScrollView style={styles.list}>
								{!isGroupLike && chat.isBotChat === true ? (
									<Text style={styles.botWarning}>
										{t(
											chat.botEncryptionMode === "e2ee"
												? "chat.botE2EE"
												: "chat.botPlaintext",
										)}
									</Text>
								) : null}
								{peer !== undefined && token !== undefined ? (
									<AliasEditor
										label={t("chatInfo.alias")}
										placeholder={t("chatInfo.aliasPlaceholder")}
										value={draft}
										hasAlias={aliases[peer.id] !== undefined}
										saved={aliasSaved}
										savedLabel={t("chatInfo.aliasSaved")}
										removeLabel={t("chatInfo.aliasRemove")}
										saveLabel={t("chatInfo.aliasSave")}
										onChange={(value) => {
											setAliasDraft(value);
											setAliasSaved(false);
										}}
										onSave={() => {
											void setAlias(peer.id, draft).then(() => {
												setAliasDraft(null);
												setAliasSaved(true);
											});
										}}
										onRemove={() => {
											void removeAlias(peer.id).then(() => {
												setAliasDraft(null);
												setAliasSaved(false);
											});
										}}
									/>
								) : null}
								{chat.members.map((member) => (
									<View key={member.id} style={styles.member}>
										<View style={styles.rowBody}>
											<Text style={styles.rowTitle}>
												{aliases[member.id] ??
													member.displayName ??
													member.nick}
												{member.id === userId ? ` (${t("chatInfo.you")})` : ""}
											</Text>
											{member.username !== undefined ? (
												<Text style={styles.rowMeta}>@{member.username}</Text>
											) : null}
											{!isGroupLike ? (
												<Text style={styles.rowMeta}>
													{t("chatInfo.memberId")}: {member.id}
												</Text>
											) : null}
										</View>
										{member.isBot === true ? (
											<Text style={styles.badge}>{t("chatInfo.bot")}</Text>
										) : null}
									</View>
								))}
							</ScrollView>
						) : null}
					</View>
				</View>
			</View>
		</Modal>
	);
}

const styles = StyleSheet.create({
	botWarning: { color: colors.warning, fontSize: 12, marginBottom: 8 },
	backdrop: {
		flex: 1,
		backgroundColor: "rgba(0,0,0,0.55)",
		justifyContent: "center",
		padding: spacing.md,
	},
	card: {
		maxHeight: "80%",
		backgroundColor: colors.surface,
		borderRadius: radii.lg,
		padding: spacing.md,
		gap: spacing.sm,
	},
	header: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
	},
	title: { color: colors.text, fontSize: 17, fontWeight: "700" },
	closeButton: { padding: 4 },
	tabs: { gap: spacing.xs, paddingBottom: 2 },
	tab: {
		paddingHorizontal: 12,
		paddingVertical: 7,
		borderRadius: radii.pill,
		backgroundColor: colors.surfaceRaised,
	},
	tabActive: { backgroundColor: "#2f4a7a" },
	tabText: { color: colors.muted, fontSize: 13, fontWeight: "600" },
	tabTextActive: { color: colors.text },
	content: { minHeight: 180 },
	list: { maxHeight: 360 },
	empty: { color: colors.muted, fontSize: 14, paddingVertical: spacing.md },
	row: {
		flexDirection: "row",
		alignItems: "flex-start",
		gap: spacing.sm,
		paddingVertical: spacing.sm,
		borderBottomWidth: 1,
		borderBottomColor: colors.border,
	},
	rowBody: { flex: 1, minWidth: 0, gap: 2 },
	rowTitle: { color: colors.text, fontSize: 14, fontWeight: "500" },
	rowMeta: { color: colors.muted, fontSize: 12 },
	member: {
		flexDirection: "row",
		alignItems: "center",
		gap: spacing.sm,
		paddingVertical: spacing.sm,
		borderBottomWidth: 1,
		borderBottomColor: colors.border,
	},
	badge: {
		color: "#d0bfff",
		fontSize: 11,
		fontWeight: "700",
		backgroundColor: "#2b2140",
		paddingHorizontal: 6,
		paddingVertical: 2,
		borderRadius: 6,
	},
	aliasBox: { gap: 6, paddingVertical: spacing.sm },
	aliasLabel: { color: colors.muted, fontSize: 12 },
	aliasRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
	aliasInput: {
		flex: 1,
		color: colors.text,
		fontSize: 14,
		backgroundColor: colors.surfaceRaised,
		borderRadius: radii.sm,
		paddingHorizontal: 10,
		paddingVertical: 7,
	},
	aliasButton: {
		paddingHorizontal: 12,
		paddingVertical: 8,
		borderRadius: radii.sm,
		backgroundColor: "#2f4a7a",
	},
	aliasButtonText: { color: colors.text, fontSize: 13, fontWeight: "600" },
	aliasActions: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
	aliasRemove: { color: colors.accent, fontSize: 12 },
	aliasSaved: { color: colors.success, fontSize: 12 },
});

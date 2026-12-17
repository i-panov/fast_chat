import type { User } from "@fastchat/shared/types/api";
import {
	ActivityIndicator,
	Pressable,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import {
	MAX_GROUP_NAME,
	runeLength,
	stripControlChars,
} from "../../app/formValidation.ts";
import type {
	ChannelDraft,
	NewChatMode,
} from "../../app/hooks/useNewChatFlow.ts";
import { useI18n } from "../../i18n/store.ts";

const HANDLE_RE = /^[a-z][a-z0-9_]{2,31}$/;

export function ModeTabs({
	mode,
	onChange,
}: {
	mode: NewChatMode;
	onChange: (mode: NewChatMode) => void;
}) {
	const { t } = useI18n();
	return (
		<View style={styles.modeRow}>
			{(["private", "group", "channel"] as const).map((item) => (
				<Pressable
					key={item}
					style={[styles.modeButton, mode === item && styles.modeActive]}
					onPress={() => onChange(item)}
				>
					<Text style={styles.modeText}>
						{t(
							item === "private"
								? "Private"
								: item === "group"
									? "Group"
									: "Channel",
						)}
					</Text>
				</Pressable>
			))}
		</View>
	);
}

export function UserRow({
	user,
	mode,
	busy,
	onPress,
}: {
	user: User;
	mode: NewChatMode;
	busy: boolean;
	onPress: () => void;
}) {
	const { t } = useI18n();
	return (
		<Pressable style={styles.row} disabled={busy} onPress={onPress}>
			<View style={styles.avatar}>
				<Text style={styles.avatarText}>
					{(user.displayName ?? user.nick).slice(0, 1).toUpperCase()}
				</Text>
			</View>
			<View style={styles.rowBody}>
				<Text style={styles.nick} numberOfLines={1}>
					{user.displayName ?? user.nick}
				</Text>
				<Text style={styles.meta} numberOfLines={1}>
					@{user.nick} · {user.id}
				</Text>
			</View>
			{busy ? (
				<ActivityIndicator color="#7aa2ff" />
			) : (
				<Text style={styles.startText}>
					{mode === "private" ? t("Chat") : t("Add")}
				</Text>
			)}
		</Pressable>
	);
}

export function GroupComposer({
	groupName,
	picked,
	busy,
	onNameChange,
	onUnpick,
	onCreate,
}: {
	groupName: string;
	picked: User[];
	busy: boolean;
	onNameChange: (value: string) => void;
	onUnpick: (id: string) => void;
	onCreate: () => void;
}) {
	const { t } = useI18n();
	return (
		<View style={styles.formBox}>
			<TextInput
				style={styles.input}
				placeholder={t("Group name")}
				placeholderTextColor="#6b7280"
				value={groupName}
				onChangeText={onNameChange}
				editable={!busy}
			/>
			{picked.length > 0 ? (
				<View style={styles.chips}>
					{picked.map((user) => (
						<Pressable
							key={user.id}
							style={styles.chip}
							onPress={() => onUnpick(user.id)}
						>
							<Text style={styles.chipText}>
								{user.displayName ?? user.nick} ×
							</Text>
						</Pressable>
					))}
				</View>
			) : null}
			<Pressable
				style={styles.primaryButton}
				disabled={busy}
				onPress={onCreate}
			>
				{busy ? (
					<ActivityIndicator color="#fff" />
				) : (
					<Text style={styles.primaryButtonText}>{t("Create group")}</Text>
				)}
			</Pressable>
		</View>
	);
}

export function ChannelComposer({
	draft,
	busy,
	onChange,
	onCreate,
}: {
	draft: ChannelDraft;
	busy: boolean;
	onChange: (next: ChannelDraft) => void;
	onCreate: () => void;
}) {
	const { t } = useI18n();
	const handle = draft.handle.trim().toLowerCase();
	const invalidHandle =
		draft.mode === "server" && handle !== "" && !HANDLE_RE.test(handle);
	const tooLongDescription = runeLength(draft.description.trim()) > 255;
	const tooLongName =
		runeLength(draft.name.trim()) > MAX_GROUP_NAME || draft.name.trim() === "";
	const disabled = busy || tooLongName || tooLongDescription || invalidHandle;
	return (
		<View style={styles.formBox}>
			<TextInput
				style={styles.input}
				placeholder={t("Channel name")}
				placeholderTextColor="#6b7280"
				value={draft.name}
				onChangeText={(next) => onChange({ ...draft, name: next })}
				editable={!busy}
			/>
			<TextInput
				style={styles.input}
				placeholder={t("Description")}
				placeholderTextColor="#6b7280"
				value={draft.description}
				onChangeText={(next) =>
					onChange({ ...draft, description: stripControlChars(next) })
				}
				editable={!busy}
			/>
			<View style={styles.modeRowInline}>
				<Pressable
					style={[
						styles.modeButton,
						draft.mode === "server" && styles.modeActive,
					]}
					onPress={() => onChange({ ...draft, mode: "server" })}
				>
					<Text style={styles.modeText}>{t("Public")}</Text>
				</Pressable>
				<Pressable
					style={[
						styles.modeButton,
						draft.mode === "e2ee" && styles.modeActive,
					]}
					onPress={() => onChange({ ...draft, mode: "e2ee" })}
				>
					<Text style={styles.modeText}>{t("Private E2EE")}</Text>
				</Pressable>
			</View>
			{draft.mode === "server" ? (
				<>
					<TextInput
						style={styles.input}
						placeholder={t("Handle, e.g. news")}
						placeholderTextColor="#6b7280"
						autoCapitalize="none"
						value={draft.handle}
						onChangeText={(next) =>
							onChange({ ...draft, handle: stripControlChars(next) })
						}
						editable={!busy}
					/>
					{invalidHandle ? (
						<Text style={styles.error}>{t("Handle format is invalid")}</Text>
					) : null}
				</>
			) : (
				<Text style={styles.meta}>
					{t("Private channel: messages are E2EE and only admins can post.")}
				</Text>
			)}
			<Pressable
				style={styles.primaryButton}
				disabled={disabled}
				onPress={onCreate}
			>
				{busy ? (
					<ActivityIndicator color="#fff" />
				) : (
					<Text style={styles.primaryButtonText}>{t("Create channel")}</Text>
				)}
			</Pressable>
		</View>
	);
}

const styles = StyleSheet.create({
	modeRow: {
		flexDirection: "row",
		gap: 8,
		paddingHorizontal: 12,
		paddingTop: 12,
	},
	modeRowInline: { flexDirection: "row", gap: 8 },
	modeButton: {
		flex: 1,
		backgroundColor: "#1a1d24",
		borderRadius: 10,
		paddingVertical: 9,
		alignItems: "center",
	},
	modeActive: { backgroundColor: "#2b4f8b" },
	modeText: { color: "#f4f6fb", fontSize: 14, fontWeight: "600" },
	formBox: { paddingHorizontal: 12, paddingTop: 12, gap: 8 },
	chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
	chip: {
		backgroundColor: "#1f2430",
		borderRadius: 14,
		paddingHorizontal: 10,
		paddingVertical: 5,
	},
	chipText: { color: "#cdd5e4", fontSize: 12 },
	primaryButton: {
		backgroundColor: "#3b82f6",
		borderRadius: 10,
		paddingVertical: 11,
		alignItems: "center",
	},
	primaryButtonText: { color: "#fff", fontSize: 14, fontWeight: "600" },
	input: {
		backgroundColor: "#1a1d24",
		color: "#f4f6fb",
		borderRadius: 12,
		paddingHorizontal: 12,
		paddingVertical: 10,
		fontSize: 15,
	},
	row: {
		flexDirection: "row",
		alignItems: "center",
		gap: 10,
		backgroundColor: "#1a1d24",
		borderRadius: 12,
		padding: 12,
	},
	avatar: {
		width: 40,
		height: 40,
		borderRadius: 20,
		backgroundColor: "#2b3445",
		alignItems: "center",
		justifyContent: "center",
	},
	avatarText: { color: "#dbe5ff", fontSize: 16, fontWeight: "700" },
	rowBody: { flex: 1, gap: 2 },
	nick: { color: "#f4f6fb", fontSize: 15, fontWeight: "600" },
	meta: { color: "#8f98ab", fontSize: 12 },
	startText: { color: "#9fc0ff", fontSize: 13, fontWeight: "600" },
	error: { color: "#ff8a8a", fontSize: 12 },
});

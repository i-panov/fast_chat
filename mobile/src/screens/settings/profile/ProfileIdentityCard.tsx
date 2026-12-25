import { Ionicons } from "@expo/vector-icons";
import {
	ActivityIndicator,
	Pressable,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { useI18n } from "../../../i18n/store.ts";
import { colors, fontSizes, radii, spacing } from "../../../platform/theme.ts";
import { MobileAvatar } from "../../common/MobileAvatar.tsx";

interface ProfileIdentityCardProps {
	userId: string;
	email: string;
	nick: string;
	avatarUrl?: string;
	token?: string;
	draft: string | null;
	busy: "save" | "profile" | "avatar" | null;
	error: string | null;
	notice: string | null;
	onOpenAvatar: () => void;
	onEditName: () => void;
	onCancelEdit: () => void;
	onSaveName: () => void;
	onChangeName: (next: string) => void;
	onCopyId: () => void;
}

export function ProfileIdentityCard({
	userId,
	email,
	nick,
	avatarUrl,
	token,
	draft,
	busy,
	error,
	notice,
	onOpenAvatar,
	onEditName,
	onCancelEdit,
	onSaveName,
	onChangeName,
	onCopyId,
}: ProfileIdentityCardProps) {
	const { t } = useI18n();
	const editing = draft !== null;
	const draftValue = draft ?? "";
	return (
		<View style={styles.card}>
			<View style={styles.topRow}>
				<View style={styles.avatarWrap}>
					<MobileAvatar
						avatarUrl={avatarUrl}
						token={token}
						label={nick}
						size={72}
						testID="profile-avatar"
						onPress={onOpenAvatar}
					/>
					<View style={styles.cameraBadge} pointerEvents="none">
						{busy === "avatar" ? (
							<ActivityIndicator size="small" color={colors.text} />
						) : (
							<Ionicons name="camera" size={14} color={colors.text} />
						)}
					</View>
				</View>
				<View style={styles.info}>
					{editing ? (
						<View style={styles.editBlock}>
							<TextInput
								testID="profile-name-input"
								style={styles.input}
								placeholder={t("Display name")}
								placeholderTextColor={colors.muted}
								value={draftValue}
								editable={busy === null}
								autoFocus
								onChangeText={onChangeName}
							/>
							<View style={styles.editActions}>
								<Pressable
									testID="profile-name-cancel"
									style={({ pressed }) => [
										styles.cancelButton,
										pressed && styles.pressed,
									]}
									disabled={busy !== null}
									onPress={onCancelEdit}
								>
									<Text style={styles.cancelButtonText}>{t("Cancel")}</Text>
								</Pressable>
								<Pressable
									testID="profile-name-save"
									style={({ pressed }) => [
										styles.saveButton,
										pressed && styles.pressed,
										busy !== null || draftValue.trim() === ""
											? styles.disabled
											: null,
									]}
									disabled={busy !== null || draftValue.trim() === ""}
									onPress={onSaveName}
								>
									{busy === "save" ? (
										<ActivityIndicator size="small" color={colors.text} />
									) : (
										<Text style={styles.saveButtonText}>{t("Save")}</Text>
									)}
								</Pressable>
							</View>
						</View>
					) : (
						<View style={styles.nameRow}>
							<Text style={styles.name} numberOfLines={1}>
								{nick}
							</Text>
							<Pressable
								testID="profile-edit-name"
								style={({ pressed }) => [
									styles.editButton,
									pressed && styles.pressed,
								]}
								hitSlop={8}
								accessibilityRole="button"
								accessibilityLabel={t("Edit")}
								onPress={onEditName}
							>
								<Ionicons
									name="pencil-outline"
									size={16}
									color={colors.accent}
								/>
							</Pressable>
						</View>
					)}
					<Text style={styles.meta} numberOfLines={1}>
						{email}
					</Text>
					<View style={styles.idRow}>
						<Text style={styles.idText} numberOfLines={1} selectable>
							{userId}
						</Text>
						<Pressable
							testID="profile-copy-id"
							style={({ pressed }) => [
								styles.copyButton,
								pressed && styles.pressed,
							]}
							hitSlop={8}
							accessibilityRole="button"
							accessibilityLabel={t("Copy ID")}
							onPress={onCopyId}
						>
							<Ionicons name="copy-outline" size={14} color={colors.muted} />
						</Pressable>
					</View>
				</View>
			</View>
			{error !== null ? <Text style={styles.error}>{error}</Text> : null}
			{notice !== null ? <Text style={styles.notice}>{notice}</Text> : null}
		</View>
	);
}

const styles = StyleSheet.create({
	card: {
		marginHorizontal: spacing.lg,
		marginTop: spacing.lg,
		backgroundColor: colors.surface,
		borderRadius: radii.lg,
		borderWidth: 1,
		borderColor: colors.borderSoft,
		padding: spacing.lg,
		gap: spacing.sm,
	},
	topRow: {
		flexDirection: "row",
		alignItems: "center",
		gap: spacing.lg,
	},
	avatarWrap: { position: "relative" },
	cameraBadge: {
		position: "absolute",
		right: -2,
		bottom: -2,
		width: 26,
		height: 26,
		borderRadius: radii.pill,
		backgroundColor: colors.accentStrong,
		borderWidth: 2,
		borderColor: colors.surface,
		alignItems: "center",
		justifyContent: "center",
	},
	info: { flex: 1, minWidth: 0, gap: 3 },
	nameRow: {
		flexDirection: "row",
		alignItems: "center",
		gap: spacing.xs,
	},
	name: {
		color: colors.text,
		fontSize: fontSizes.lg,
		fontWeight: "700",
		flexShrink: 1,
	},
	editButton: {
		width: 28,
		height: 28,
		borderRadius: radii.pill,
		alignItems: "center",
		justifyContent: "center",
	},
	meta: { color: colors.muted, fontSize: fontSizes.sm },
	idRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
	idText: {
		color: colors.mutedSoft,
		fontSize: fontSizes.xs,
		flexShrink: 1,
	},
	copyButton: {
		width: 24,
		height: 24,
		borderRadius: radii.pill,
		alignItems: "center",
		justifyContent: "center",
	},
	editBlock: { gap: spacing.sm },
	input: {
		backgroundColor: colors.input,
		color: colors.text,
		borderRadius: radii.md,
		paddingHorizontal: spacing.md,
		paddingVertical: spacing.sm,
		fontSize: fontSizes.md,
	},
	editActions: { flexDirection: "row", gap: spacing.sm },
	cancelButton: {
		flex: 1,
		borderRadius: radii.sm,
		paddingVertical: spacing.sm,
		alignItems: "center",
		backgroundColor: colors.surfaceRaised,
	},
	cancelButtonText: {
		color: colors.muted,
		fontSize: fontSizes.sm,
		fontWeight: "600",
	},
	saveButton: {
		flex: 1,
		borderRadius: radii.sm,
		paddingVertical: spacing.sm,
		alignItems: "center",
		backgroundColor: colors.accentStrong,
	},
	saveButtonText: {
		color: colors.text,
		fontSize: fontSizes.sm,
		fontWeight: "700",
	},
	disabled: { opacity: 0.5 },
	pressed: { opacity: 0.7 },
	error: { color: colors.dangerSoft, fontSize: fontSizes.sm },
	notice: { color: colors.success, fontSize: fontSizes.sm },
});

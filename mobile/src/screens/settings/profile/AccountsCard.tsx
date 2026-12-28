import { Ionicons } from "@expo/vector-icons";
import type { StoredAccount } from "@fastchat/shared/types/session";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import type { MobileSessionSnapshot } from "../../../app/MobileSession.ts";
import { useI18n } from "../../../i18n/store.ts";
import { colors, fontSizes, radii, spacing } from "../../../platform/theme.ts";
import { MobileAvatar } from "../../common/MobileAvatar.tsx";
import { SettingsRow, SettingsSection } from "../components/SettingsList.tsx";

function AccountRow({
	account,
	active,
	last,
	onSwitch,
	onRemove,
}: {
	account: StoredAccount;
	active: boolean;
	last: boolean;
	onSwitch: () => void;
	onRemove: () => void;
}) {
	const { t } = useI18n();
	return (
		<Pressable
			testID={`profile-account-${account.user.id}`}
			style={({ pressed }) => [
				styles.accountRow,
				last ? null : styles.rowDivider,
				!active && pressed ? styles.rowPressed : null,
			]}
			disabled={active}
			accessibilityRole="button"
			accessibilityLabel={
				active
					? `${account.user.nick}, ${t("Active")}`
					: `${t("Switch")} ${account.user.nick}`
			}
			onPress={onSwitch}
		>
			<MobileAvatar
				avatarUrl={account.user.avatarUrl}
				token={account.token}
				label={account.user.nick}
				size={36}
			/>
			<View style={styles.accountInfo}>
				<Text style={styles.accountName} numberOfLines={1}>
					{account.user.nick}
				</Text>
				<Text style={styles.accountMeta} numberOfLines={1}>
					{account.email || account.user.id}
				</Text>
			</View>
			{active ? (
				<View style={styles.badge}>
					<Text style={styles.badgeText}>{t("Active")}</Text>
				</View>
			) : (
				<Pressable
					testID={`profile-account-remove-${account.user.id}`}
					style={({ pressed }) => [
						styles.removeButton,
						pressed && styles.removePressed,
					]}
					hitSlop={8}
					accessibilityRole="button"
					accessibilityLabel={`${t("Remove")} ${account.user.nick}`}
					onPress={onRemove}
				>
					<Ionicons name="trash-outline" size={18} color={colors.dangerSoft} />
				</Pressable>
			)}
		</Pressable>
	);
}

export function AccountsCard({
	snapshot,
	activeToken,
	onSwitch,
	onRemove,
	onAddAccount,
	onLogout,
	onLogoutAll,
	onClearAllData,
}: {
	snapshot: MobileSessionSnapshot;
	activeToken: string;
	onSwitch: (token: string) => void;
	onRemove: (token: string) => void;
	onAddAccount: () => void;
	onLogout: () => void;
	onLogoutAll: () => void;
	onClearAllData: () => void;
}) {
	const { t } = useI18n();

	function confirmRemove(account: StoredAccount): void {
		Alert.alert(
			t("Remove account?"),
			t("This account will be removed from this device."),
			[
				{ text: t("Cancel"), style: "cancel" },
				{
					text: t("Remove"),
					style: "destructive",
					onPress: () => onRemove(account.token),
				},
			],
		);
	}

	function confirmLogout(): void {
		Alert.alert(
			t("Log out?"),
			t("You will need to sign in again on this device."),
			[
				{ text: t("Cancel"), style: "cancel" },
				{
					text: t("Logout"),
					style: "destructive",
					onPress: onLogout,
				},
			],
		);
	}

	function confirmLogoutAll(): void {
		Alert.alert(
			t("Log out all accounts?"),
			t("All accounts on this device will be signed out."),
			[
				{ text: t("Cancel"), style: "cancel" },
				{
					text: t("Log out all accounts"),
					style: "destructive",
					onPress: onLogoutAll,
				},
			],
		);
	}

	function confirmClearAll(): void {
		Alert.alert(t("accounts.clearDataTitle"), t("accounts.clearDataConfirm"), [
			{ text: t("Cancel"), style: "cancel" },
			{
				text: t("accounts.clearData"),
				style: "destructive",
				onPress: onClearAllData,
			},
		]);
	}

	return (
		<>
			<SettingsSection title={t("Accounts")}>
				{snapshot.accounts.map((account) => (
					<AccountRow
						key={account.token}
						account={account}
						active={account.token === activeToken}
						last={false}
						onSwitch={() => onSwitch(account.token)}
						onRemove={() => confirmRemove(account)}
					/>
				))}
				<SettingsRow
					testID="profile-add-account"
					icon="add-circle-outline"
					label={t("Add account")}
					onPress={onAddAccount}
					last
				/>
			</SettingsSection>
			<SettingsSection>
				<SettingsRow
					testID="profile-logout"
					icon="log-out-outline"
					label={t("Logout")}
					destructive
					showChevron={false}
					onPress={confirmLogout}
					last={snapshot.accounts.length <= 1}
				/>
				{snapshot.accounts.length > 1 ? (
					<SettingsRow
						testID="profile-logout-all"
						icon="trash-outline"
						label={t("Log out all accounts")}
						destructive
						showChevron={false}
						onPress={confirmLogoutAll}
						last={false}
					/>
				) : null}
				<SettingsRow
					testID="profile-clear-data"
					icon="warning-outline"
					label={t("accounts.clearData")}
					destructive
					showChevron={false}
					onPress={confirmClearAll}
					last
				/>
			</SettingsSection>
		</>
	);
}

const styles = StyleSheet.create({
	accountRow: {
		flexDirection: "row",
		alignItems: "center",
		gap: spacing.md,
		minHeight: 58,
		paddingHorizontal: spacing.md,
		paddingVertical: spacing.sm,
	},
	rowDivider: {
		borderBottomWidth: 1,
		borderBottomColor: colors.borderSoft,
	},
	rowPressed: { backgroundColor: colors.surfaceRaised },
	accountInfo: { flex: 1, minWidth: 0, gap: 2 },
	accountName: {
		color: colors.text,
		fontSize: fontSizes.md,
		fontWeight: "500",
	},
	accountMeta: { color: colors.muted, fontSize: fontSizes.sm },
	badge: {
		backgroundColor: colors.successSurface,
		borderRadius: radii.pill,
		paddingHorizontal: spacing.sm,
		paddingVertical: 4,
	},
	badgeText: {
		color: colors.success,
		fontSize: fontSizes.xs,
		fontWeight: "700",
	},
	removeButton: {
		width: 36,
		height: 36,
		borderRadius: radii.pill,
		alignItems: "center",
		justifyContent: "center",
	},
	removePressed: { backgroundColor: colors.dangerSurface },
});

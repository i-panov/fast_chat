import type { StoredAccount } from "@fastchat/shared/types/session";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { MobileSessionSnapshot } from "../../app/MobileSession.ts";
import { useI18n } from "../../i18n/store.ts";
import { colors, fontSizes, radii, spacing } from "../../platform/theme.ts";

function AccountRow({
	account,
	active,
	onSwitch,
	onRemove,
}: {
	account: StoredAccount;
	active: boolean;
	onSwitch: () => void;
	onRemove: () => void;
}) {
	const { t } = useI18n();
	return (
		<View style={styles.accountRow}>
			<View style={styles.accountInfo}>
				<Text style={styles.accountName}>
					{account.user.nick}
					{active ? ` ${t("(active)")}` : ""}
				</Text>
				<Text style={styles.meta}>{account.email || account.user.id}</Text>
			</View>
			{!active ? (
				<View style={styles.accountActions}>
					<Pressable style={styles.smallButton} onPress={onSwitch}>
						<Text style={styles.smallButtonText}>{t("Switch")}</Text>
					</Pressable>
					<Pressable style={styles.smallButton} onPress={onRemove}>
						<Text style={styles.removeText}>{t("Remove")}</Text>
					</Pressable>
				</View>
			) : null}
		</View>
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
}: {
	snapshot: MobileSessionSnapshot;
	activeToken: string;
	onSwitch: (token: string) => void;
	onRemove: (token: string) => void;
	onAddAccount: () => void;
	onLogout: () => void;
	onLogoutAll: () => void;
}) {
	const { t } = useI18n();
	return (
		<View style={styles.card}>
			<Text style={styles.cardTitle}>{t("Accounts")}</Text>
			{snapshot.accounts.map((account) => (
				<AccountRow
					key={account.token}
					account={account}
					active={account.token === activeToken}
					onSwitch={() => onSwitch(account.token)}
					onRemove={() => onRemove(account.token)}
				/>
			))}
			<Pressable style={styles.secondaryButton} onPress={onAddAccount}>
				<Text style={styles.secondaryButtonText}>{t("Add account")}</Text>
			</Pressable>
			<Pressable
				style={styles.dangerButton}
				accessibilityRole="button"
				accessibilityLabel={t("Logout")}
				onPress={onLogout}
			>
				<Text style={styles.dangerButtonText}>{t("Logout")}</Text>
			</Pressable>
			<Pressable style={styles.dangerButton} onPress={onLogoutAll}>
				<Text style={styles.dangerButtonText}>{t("Log out all accounts")}</Text>
			</Pressable>
		</View>
	);
}

const styles = StyleSheet.create({
	accountRow: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		gap: spacing.sm,
		paddingVertical: spacing.xs,
	},
	accountInfo: { flex: 1, minWidth: 0 },
	accountName: {
		color: colors.text,
		fontSize: fontSizes.sm,
		fontWeight: "600",
	},
	meta: { color: colors.muted, fontSize: fontSizes.xs },
	accountActions: { flexDirection: "row", gap: spacing.xs },
	smallButton: {
		backgroundColor: colors.surfaceRaised,
		borderRadius: radii.sm,
		paddingHorizontal: spacing.sm,
		paddingVertical: 5,
	},
	smallButtonText: {
		color: colors.text,
		fontSize: fontSizes.xs,
		fontWeight: "600",
	},
	removeText: { color: colors.dangerSoft, fontSize: fontSizes.xs },
	card: {
		marginHorizontal: spacing.md,
		backgroundColor: colors.surface,
		borderRadius: radii.lg,
		padding: spacing.lg,
		gap: 10,
	},
	cardTitle: { color: colors.text, fontSize: fontSizes.lg, fontWeight: "700" },
	secondaryButton: {
		backgroundColor: colors.surfaceRaised,
		borderRadius: radii.md,
		paddingVertical: 11,
		alignItems: "center",
	},
	secondaryButtonText: {
		color: "#cdd5e4",
		fontSize: fontSizes.sm,
		fontWeight: "600",
	},
	dangerButton: {
		borderRadius: radii.md,
		paddingVertical: 11,
		alignItems: "center",
		borderWidth: 1,
		borderColor: "#6b2b2b",
	},
	dangerButtonText: {
		color: colors.dangerSoft,
		fontSize: fontSizes.sm,
		fontWeight: "600",
	},
});

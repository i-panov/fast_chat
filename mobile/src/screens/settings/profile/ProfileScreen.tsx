import { runSync } from "@fastchat/shared/sync/syncEngine";
import { useState } from "react";
import { ScrollView, StyleSheet } from "react-native";
import type {
	MobileSessionController,
	MobileSessionSnapshot,
} from "../../../app/MobileSession.ts";
import { useSystemBack } from "../../../app/navigation/useSystemBack.ts";
import { useI18n } from "../../../i18n/store.ts";
import type { MobilePlatform } from "../../../platform/runtime.ts";
import { colors, spacing } from "../../../platform/theme.ts";
import { KeyboardScreen } from "../../common/KeyboardScreen.tsx";
import {
	type SettingsActionOption,
	SettingsActionSheet,
} from "../components/SettingsActionSheet.tsx";
import {
	SettingsHeader,
	SettingsRow,
	SettingsSection,
} from "../components/SettingsList.tsx";
import { AccountsCard } from "./AccountsCard.tsx";
import { NotificationsSummaryRow } from "./NotificationsSummaryRow.tsx";
import { ProfileIdentityCard } from "./ProfileIdentityCard.tsx";
import { ServerInfoCard } from "./ServerInfoCard.tsx";
import { useProfileController } from "./useProfileController.ts";

interface ProfileScreenProps {
	platform: MobilePlatform;
	session: MobileSessionController;
	snapshot: MobileSessionSnapshot;
	onBack: () => void;
	onAddAccount: () => void;
	onNotifications: () => void;
	onSecurity: () => void;
	onSessions: () => void;
	onBlocked: () => void;
	onAdmin?: () => void;
	onLogout: () => void;
}

export function ProfileScreen(props: ProfileScreenProps) {
	const {
		platform,
		session,
		snapshot,
		onBack,
		onAddAccount,
		onNotifications,
		onSecurity,
		onSessions,
		onBlocked,
		onAdmin,
		onLogout,
	} = props;
	const { t } = useI18n();
	const profile = useProfileController(platform, session, snapshot);
	const [avatarSheetOpen, setAvatarSheetOpen] = useState(false);
	const [languageSheetOpen, setLanguageSheetOpen] = useState(false);
	const { activeAccount, token, draft, busy, error, notice, locale } = profile;
	useSystemBack(true, () => {
		if (draft === null) return false;
		if (busy !== "save") profile.cancelEdit();
		return true;
	});
	if (activeAccount === null) return null;

	const avatarOptions: SettingsActionOption[] = [
		{
			id: "upload-avatar",
			label: busy === "avatar" ? t("Uploading…") : t("Upload avatar"),
			icon: "image-outline",
			disabled: busy !== null,
			onPress: () => {
				setAvatarSheetOpen(false);
				void profile.uploadAvatar();
			},
		},
	];
	if (activeAccount.user.avatarUrl !== undefined) {
		avatarOptions.push({
			id: "remove-avatar",
			label: t("Remove avatar"),
			icon: "trash-outline",
			destructive: true,
			disabled: busy !== null,
			onPress: () => {
				setAvatarSheetOpen(false);
				void profile.removeAvatar();
			},
		});
	}
	const languageOptions: SettingsActionOption[] = [
		{
			id: "language-en",
			label: "English",
			icon: "language-outline",
			selected: locale === "en",
			onPress: () => {
				profile.chooseLanguage("en");
				setLanguageSheetOpen(false);
			},
		},
		{
			id: "language-ru",
			label: "Русский",
			icon: "language-outline",
			selected: locale === "ru",
			onPress: () => {
				profile.chooseLanguage("ru");
				setLanguageSheetOpen(false);
			},
		},
	];

	return (
		<KeyboardScreen>
			<ScrollView
				style={styles.root}
				contentContainerStyle={styles.content}
				keyboardShouldPersistTaps="handled"
				showsVerticalScrollIndicator={false}
			>
				<SettingsHeader title={t("Profile")} onBack={onBack} />
				<ProfileIdentityCard
					userId={activeAccount.user.id}
					email={activeAccount.email}
					nick={activeAccount.user.nick}
					avatarUrl={activeAccount.user.avatarUrl}
					token={token ?? undefined}
					draft={draft}
					busy={busy}
					error={error}
					notice={notice}
					onOpenAvatar={() => {
						if (busy === null) setAvatarSheetOpen(true);
					}}
					onEditName={profile.startEdit}
					onCancelEdit={profile.cancelEdit}
					onSaveName={() => {
						void profile.saveDisplayName();
					}}
					onChangeName={profile.changeName}
					onCopyId={() => {
						void profile.copyUserId();
					}}
				/>

				<SettingsSection title={t("Security")}>
					<SettingsRow
						testID="profile-security"
						icon="shield-checkmark-outline"
						label={t("Security & backup")}
						onPress={onSecurity}
					/>
					<SettingsRow
						testID="profile-sessions"
						icon="phone-portrait-outline"
						label={t("Devices & sessions")}
						onPress={onSessions}
					/>
					<SettingsRow
						testID="profile-blocked"
						icon="ban-outline"
						iconColor={colors.warning}
						label={t("Blocked users")}
						onPress={onBlocked}
						last={onAdmin === undefined}
					/>
					{onAdmin !== undefined ? (
						<SettingsRow
							testID="profile-admin"
							icon="settings-outline"
							label={t("Admin panel")}
							onPress={onAdmin}
							last
						/>
					) : null}
				</SettingsSection>

				<SettingsSection title={t("Notifications")}>
					<NotificationsSummaryRow
						token={activeAccount.token}
						onPress={onNotifications}
						last
					/>
				</SettingsSection>

				<SettingsSection title={t("App")}>
					<SettingsRow
						testID="profile-language"
						icon="language-outline"
						label={t("Language")}
						value={locale === "en" ? "English" : "Русский"}
						onPress={() => setLanguageSheetOpen(true)}
						last={false}
					/>
					<SettingsRow
						testID="profile-refresh-cache"
						icon="refresh-outline"
						label={t("accounts.refreshCache")}
						onPress={() => {
							void platform.fileCache.clearDecryptedFileCache(null);
							void runSync();
						}}
						last
					/>
				</SettingsSection>

				<AccountsCard
					snapshot={snapshot}
					activeToken={activeAccount.token}
					onSwitch={(nextToken) => session.switchAccount(nextToken)}
					onRemove={(nextToken) => session.removeAccount(nextToken)}
					onAddAccount={onAddAccount}
					onLogout={onLogout}
					onLogoutAll={() => {
						void session.logoutAll();
					}}
					onClearAllData={() => {
						void session.clearAllData();
					}}
				/>
				<ServerInfoCard />
			</ScrollView>
			<SettingsActionSheet
				visible={avatarSheetOpen}
				title={t("Change avatar")}
				options={avatarOptions}
				onClose={() => setAvatarSheetOpen(false)}
			/>
			<SettingsActionSheet
				visible={languageSheetOpen}
				title={t("Language")}
				options={languageOptions}
				onClose={() => setLanguageSheetOpen(false)}
			/>
		</KeyboardScreen>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: colors.bg },
	content: { paddingBottom: spacing.xl * 2 },
});

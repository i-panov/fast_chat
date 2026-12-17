import {
	getMyProfile,
	updateProfile,
	uploadFile,
	uploadUserAvatar,
} from "@fastchat/shared/api";
import type { StoredAccount } from "@fastchat/shared/types/session";
import { useEffect, useState } from "react";
import {
	ActivityIndicator,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import {
	stripControlChars,
	validateDisplayName,
} from "../../app/formValidation.ts";
import type {
	MobileSessionController,
	MobileSessionSnapshot,
} from "../../app/MobileSession.ts";
import { pickImageFile } from "../../app/pickImage.ts";
import { persistLocalePreference } from "../../i18n/persistence.ts";
import { useI18n } from "../../i18n/store.ts";
import { expoSecureValueStore } from "../../platform/expoSecureStore.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { KeyboardScreen } from "../common/KeyboardScreen.tsx";
import { MobileAvatar } from "../common/MobileAvatar.tsx";
import { NotificationsCard } from "./NotificationsCard.tsx";
import { ServerInfoCard } from "./ServerInfoCard.tsx";

const REQUEST_FAILED_KEY = "Request failed";

interface ProfileScreenProps {
	platform: MobilePlatform;
	session: MobileSessionController;
	snapshot: MobileSessionSnapshot;
	onBack: () => void;
	onAddAccount: () => void;
	onSecurity: () => void;
	onSessions: () => void;
	onBlocked: () => void;
	onAdmin?: () => void;
}

function ProfileAvatarBlock({
	avatarUrl,
	token,
	label,
	busy,
	onUpload,
	onRemove,
}: {
	avatarUrl?: string;
	token?: string;
	label: string;
	busy: boolean;
	onUpload: () => void;
	onRemove: () => void;
}) {
	const { t } = useI18n();
	return (
		<View style={styles.avatarRow}>
			<MobileAvatar
				avatarUrl={avatarUrl}
				token={token}
				label={label}
				size={64}
			/>
			<View style={styles.avatarActions}>
				<Pressable
					style={styles.smallButton}
					disabled={busy}
					onPress={onUpload}
				>
					<Text style={styles.smallButtonText}>
						{busy ? t("Uploading…") : t("Upload avatar")}
					</Text>
				</Pressable>
				{avatarUrl !== undefined ? (
					<Pressable
						style={styles.smallButton}
						disabled={busy}
						onPress={onRemove}
					>
						<Text style={styles.removeText}>{t("Remove avatar")}</Text>
					</Pressable>
				) : null}
			</View>
		</View>
	);
}

function SecurityLinksCard({
	onSecurity,
	onSessions,
	onBlocked,
	onAdmin,
}: {
	onSecurity: () => void;
	onSessions: () => void;
	onBlocked: () => void;
	onAdmin?: () => void;
}) {
	const { t } = useI18n();
	return (
		<View style={styles.card}>
			<Text style={styles.cardTitle}>{t("Security")}</Text>
			<Pressable style={styles.secondaryButton} onPress={onSecurity}>
				<Text style={styles.secondaryButtonText}>{t("Security & backup")}</Text>
			</Pressable>
			<Pressable style={styles.secondaryButton} onPress={onSessions}>
				<Text style={styles.secondaryButtonText}>
					{t("Devices & sessions")}
				</Text>
			</Pressable>
			<Pressable style={styles.secondaryButton} onPress={onBlocked}>
				<Text style={styles.secondaryButtonText}>{t("Blocked users")}</Text>
			</Pressable>
			{onAdmin !== undefined ? (
				<Pressable style={styles.secondaryButton} onPress={onAdmin}>
					<Text style={styles.secondaryButtonText}>{t("Admin panel")}</Text>
				</Pressable>
			) : null}
		</View>
	);
}

function LanguageCard() {
	const { t, locale, setLocale } = useI18n();
	function choose(next: "en" | "ru"): void {
		setLocale(next);
		void persistLocalePreference(next, expoSecureValueStore);
	}
	return (
		<View style={styles.card}>
			<Text style={styles.cardTitle}>{t("Language")}</Text>
			<View style={styles.languageRow}>
				<Pressable
					style={[
						styles.languageButton,
						locale === "en" ? styles.languageActive : null,
					]}
					onPress={() => choose("en")}
				>
					<Text style={styles.secondaryButtonText}>English</Text>
				</Pressable>
				<Pressable
					style={[
						styles.languageButton,
						locale === "ru" ? styles.languageActive : null,
					]}
					onPress={() => choose("ru")}
				>
					<Text style={styles.secondaryButtonText}>Русский</Text>
				</Pressable>
			</View>
		</View>
	);
}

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

export function ProfileScreen(props: ProfileScreenProps) {
	const { platform, session, snapshot, onBack, onAddAccount } = props;
	const { onSecurity, onSessions, onBlocked, onAdmin } = props;
	const { t } = useI18n();
	const activeAccount = snapshot.activeAccount;
	const [draft, setDraft] = useState<string | null>(null);
	const [busy, setBusy] = useState<"save" | "profile" | "avatar" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const token = activeAccount?.token ?? null;
	const userId = activeAccount?.user.id ?? null;
	useEffect(() => {
		if (token === null || userId === null) return;
		let cancelled = false;
		setBusy("profile");
		void getMyProfile(token)
			.then(({ user }) => {
				if (cancelled) return;
				session.updateAccountUser({
					id: userId,
					nick: user.displayName ?? user.nick,
					...(user.avatarUrl === undefined
						? {}
						: { avatarUrl: user.avatarUrl }),
				});
			})
			.catch(() => undefined)
			.finally(() => {
				if (!cancelled) setBusy(null);
			});
		return () => {
			cancelled = true;
		};
	}, [session, token, userId]);

	const value = draft ?? activeAccount?.user.nick ?? "";

	async function uploadAvatar(): Promise<void> {
		if (token === null || userId === null || busy !== null) return;
		setBusy("avatar");
		setError(null);
		setNotice(null);
		try {
			const file = await pickImageFile(platform);
			if (file === null) return;
			const uploaded = await uploadFile(token, file);
			const { user } = await uploadUserAvatar(token, uploaded.file.id);
			session.updateAccountUser({
				id: userId,
				nick: user.displayName ?? user.nick ?? activeAccount?.user.nick ?? "",
				...(user.avatarUrl === undefined ? {} : { avatarUrl: user.avatarUrl }),
			});
			setNotice(t("Avatar updated"));
		} catch (err) {
			setError(err instanceof Error ? err.message : t(REQUEST_FAILED_KEY));
		} finally {
			setBusy(null);
		}
	}

	async function removeAvatar(): Promise<void> {
		if (token === null || userId === null || busy !== null) return;
		setBusy("avatar");
		setError(null);
		setNotice(null);
		try {
			const { user } = await uploadUserAvatar(token, "");
			session.updateAccountUser({
				id: userId,
				nick: user.displayName ?? user.nick ?? activeAccount?.user.nick ?? "",
				...(user.avatarUrl === undefined ? {} : { avatarUrl: user.avatarUrl }),
			});
			setNotice(t("Avatar removed"));
		} catch (err) {
			setError(err instanceof Error ? err.message : t(REQUEST_FAILED_KEY));
		} finally {
			setBusy(null);
		}
	}

	async function saveDisplayName(): Promise<void> {
		if (token === null || userId === null || busy !== null) return;
		const validationError = validateDisplayName(value.trim());
		if (validationError !== null) {
			setError(validationError);
			return;
		}
		setBusy("save");
		setError(null);
		setNotice(null);
		try {
			const { user } = await updateProfile(token, value.trim());
			session.updateAccountUser({
				id: userId,
				nick: user.displayName ?? value.trim(),
				...(user.avatarUrl === undefined ? {} : { avatarUrl: user.avatarUrl }),
			});
			setDraft(null);
			setNotice(t("Display name saved"));
		} catch (err) {
			setError(err instanceof Error ? err.message : t(REQUEST_FAILED_KEY));
		} finally {
			setBusy(null);
		}
	}

	if (activeAccount === null) return null;

	return (
		<KeyboardScreen>
			<ScrollView
				style={styles.root}
				contentContainerStyle={styles.content}
				keyboardShouldPersistTaps="handled"
			>
				<View style={styles.header}>
					<Pressable style={styles.backButton} onPress={onBack}>
						<Text style={styles.backText}>{t("‹ Chats")}</Text>
					</Pressable>
					<Text style={styles.title}>{t("Profile & accounts")}</Text>
				</View>

				<View style={styles.card}>
					<Text style={styles.cardTitle}>{t("Active profile")}</Text>
					<ProfileAvatarBlock
						avatarUrl={activeAccount.user.avatarUrl}
						token={token ?? undefined}
						label={activeAccount.user.nick}
						busy={busy === "avatar"}
						onUpload={() => {
							void uploadAvatar();
						}}
						onRemove={() => {
							void removeAvatar();
						}}
					/>
					<Text style={styles.meta}>
						{activeAccount.user.nick} · {activeAccount.email}
					</Text>
					<Text style={styles.meta}>{activeAccount.user.id}</Text>
					<TextInput
						style={styles.input}
						placeholder={t("Display name")}
						placeholderTextColor="#6b7280"
						value={value}
						onChangeText={(next) => {
							setDraft(stripControlChars(next));
							setNotice(null);
						}}
						editable={busy === null}
					/>
					<Pressable
						style={styles.primaryButton}
						disabled={busy !== null || value.trim() === ""}
						onPress={() => {
							void saveDisplayName();
						}}
					>
						{busy === "save" ? (
							<ActivityIndicator color="#fff" />
						) : (
							<Text style={styles.primaryButtonText}>
								{t("Save display name")}
							</Text>
						)}
					</Pressable>
					{error !== null ? <Text style={styles.error}>{error}</Text> : null}
					{notice !== null ? <Text style={styles.notice}>{notice}</Text> : null}
				</View>

				<SecurityLinksCard
					onSecurity={onSecurity}
					onSessions={onSessions}
					onBlocked={onBlocked}
					onAdmin={onAdmin}
				/>
				<NotificationsCard token={activeAccount.token} />
				<ServerInfoCard />
				<LanguageCard />

				<View style={styles.card}>
					<Text style={styles.cardTitle}>{t("Accounts")}</Text>
					{snapshot.accounts.map((account) => (
						<AccountRow
							key={account.token}
							account={account}
							active={account.token === activeAccount.token}
							onSwitch={() => session.switchAccount(account.token)}
							onRemove={() => session.removeAccount(account.token)}
						/>
					))}
					<Pressable style={styles.secondaryButton} onPress={onAddAccount}>
						<Text style={styles.secondaryButtonText}>{t("Add account")}</Text>
					</Pressable>
					<Pressable
						style={styles.dangerButton}
						onPress={() => {
							void session.logoutAll();
						}}
					>
						<Text style={styles.dangerButtonText}>
							{t("Log out all accounts")}
						</Text>
					</Pressable>
				</View>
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
	avatarRow: { flexDirection: "row", alignItems: "center", gap: 12 },
	avatarActions: { gap: 6, flex: 1 },
	languageRow: { flexDirection: "row", gap: 8 },
	languageButton: {
		flex: 1,
		backgroundColor: "#1f2430",
		borderRadius: 10,
		paddingVertical: 10,
		alignItems: "center",
	},
	languageActive: { backgroundColor: "#2b4f8b" },
	accountRow: {
		flexDirection: "row",
		alignItems: "center",
		gap: 10,
		paddingVertical: 6,
		borderBottomWidth: 1,
		borderBottomColor: "#222632",
	},
	accountInfo: { flex: 1, gap: 2 },
	accountName: { color: "#f4f6fb", fontSize: 14, fontWeight: "600" },
	accountActions: { flexDirection: "row", gap: 6 },
	smallButton: {
		backgroundColor: "#1f2430",
		borderRadius: 8,
		paddingHorizontal: 9,
		paddingVertical: 6,
	},
	smallButtonText: { color: "#cdd5e4", fontSize: 12, fontWeight: "600" },
	removeText: { color: "#ff8a8a", fontSize: 12, fontWeight: "600" },
	error: { color: "#ff8a8a", fontSize: 13 },
	notice: { color: "#8fd19e", fontSize: 13 },
});

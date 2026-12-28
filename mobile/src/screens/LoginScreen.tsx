import { Ionicons } from "@expo/vector-icons";
import { type ComponentProps, useEffect, useState } from "react";
import {
	ActivityIndicator,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import type {
	AddMobileAccountParams,
	MobileSessionController,
} from "../app/MobileSession.ts";
import { persistLocalePreference } from "../i18n/persistence.ts";
import { useI18n } from "../i18n/store.ts";
import { getMobileDeviceInfo } from "../platform/device.ts";
import { expoSecureValueStore } from "../platform/expoSecureStore.ts";
import { colors, fontSizes, radii, spacing } from "../platform/theme.ts";
import { KeyboardScreen } from "./common/KeyboardScreen.tsx";

type Step = "email" | "code" | "nick";

interface LoginScreenProps {
	session: MobileSessionController;
	onAccount: (params: AddMobileAccountParams) => void;
	onBack?: () => void;
}

interface BuiltAccount {
	token: string;
	user: {
		id: string;
		nick: string;
		avatarUrl?: string;
		isAdmin?: boolean;
		isBot?: boolean;
	};
	expiresAt: string;
	sessionId?: string;
	deviceId?: string;
}

function accountParams(
	result: BuiltAccount,
	email: string,
	device: { deviceId: string; deviceName: string },
): AddMobileAccountParams {
	return {
		token: result.token,
		user: result.user,
		email: email.trim().toLowerCase(),
		expiresAt: result.expiresAt,
		sessionId: result.sessionId,
		deviceId: result.deviceId ?? device.deviceId,
		deviceName: device.deviceName,
	};
}

const REQUEST_FAILED_KEY = "Request failed";

function AuthInput({
	icon,
	label,
	testID,
	value,
	onChangeText,
	placeholder,
	keyboardType,
	maxLength,
	editable,
}: {
	icon: ComponentProps<typeof Ionicons>["name"];
	label: string;
	testID: string;
	value: string;
	onChangeText: (value: string) => void;
	placeholder: string;
	keyboardType: "email-address" | "number-pad" | "default";
	maxLength?: number;
	editable: boolean;
}) {
	return (
		<>
			<Text style={styles.label}>{label}</Text>
			<View style={styles.inputWrap}>
				<Ionicons name={icon} size={18} color={colors.mutedSoft} />
				<TextInput
					testID={testID}
					style={styles.input}
					placeholder={placeholder}
					placeholderTextColor={colors.mutedSoft}
					autoCapitalize="none"
					keyboardType={keyboardType}
					maxLength={maxLength}
					value={value}
					onChangeText={onChangeText}
					editable={editable}
				/>
			</View>
		</>
	);
}

function AuthButton({
	testID,
	label,
	busy,
	disabled,
	onPress,
}: {
	testID: string;
	label: string;
	busy: boolean;
	disabled: boolean;
	onPress: () => void;
}) {
	return (
		<Pressable
			testID={testID}
			style={({ pressed }) => [
				styles.button,
				disabled ? styles.buttonDisabled : null,
				pressed && styles.pressed,
			]}
			disabled={disabled}
			onPress={onPress}
		>
			{busy ? (
				<ActivityIndicator color="#fff" />
			) : (
				<Text style={styles.buttonText}>{label}</Text>
			)}
		</Pressable>
	);
}

const RESEND_COOLDOWN_SECONDS = 30;

// eslint-disable-next-line max-lines-per-function -- screen composes multiple sections and callbacks.
export function LoginScreen({ session, onAccount, onBack }: LoginScreenProps) {
	const { t, locale, setLocale } = useI18n();
	const fail = (err: unknown) => {
		setError(err instanceof Error ? t(err.message) : t(REQUEST_FAILED_KEY));
	};
	const [step, setStep] = useState<Step>("email");
	const [email, setEmail] = useState("");
	const [code, setCode] = useState("");
	const [nick, setNick] = useState("");
	const [displayName, setDisplayName] = useState("");
	const [setupToken, setSetupToken] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [debugCode, setDebugCode] = useState<string | null>(null);
	const [resendIn, setResendIn] = useState(0);

	useEffect(() => {
		if (resendIn === 0) return;
		const timer = setTimeout(() => setResendIn((value) => value - 1), 1000);
		return () => clearTimeout(timer);
	}, [resendIn]);

	async function requestCode(resend = false) {
		const trimmed = email.trim().toLowerCase();
		if (trimmed === "" || busy) return;
		setBusy(true);
		setError(null);
		try {
			const { debugCode: debug } = await session.loginRequest(trimmed);
			const showDebugCode =
				(typeof __DEV__ !== "undefined" && __DEV__) ||
				process.env.NODE_ENV === "test";
			setDebugCode(showDebugCode && debug !== undefined ? debug : null);
			setResendIn(RESEND_COOLDOWN_SECONDS);
			if (!resend) setStep("code");
		} catch (err) {
			fail(err);
		} finally {
			setBusy(false);
		}
	}

	function chooseLanguage(next: "en" | "ru"): void {
		setLocale(next);
		void persistLocalePreference(next, expoSecureValueStore);
	}

	async function submitCode() {
		if (code.trim().length < 6 || busy) return;
		setBusy(true);
		setError(null);
		try {
			const device = await getMobileDeviceInfo();
			const result = await session.verifyLogin(email, code, device);
			if (result.isNew) {
				setSetupToken(result.setupToken);
				setStep("nick");
			} else {
				onAccount(accountParams(result, email, device));
			}
		} catch (err) {
			fail(err);
		} finally {
			setBusy(false);
		}
	}

	async function submitNick() {
		const trimmed = nick.trim().toLowerCase();
		if (trimmed.length < 3 || trimmed.length > 32 || busy) {
			setError(t("Username must be 3..32 characters"));
			return;
		}
		setBusy(true);
		setError(null);
		try {
			const device = await getMobileDeviceInfo();
			const result = await session.completeLogin(
				setupToken,
				trimmed,
				displayName.trim() || trimmed,
				device,
			);
			onAccount(accountParams(result, email, device));
		} catch (err) {
			fail(err);
		} finally {
			setBusy(false);
		}
	}

	return (
		<KeyboardScreen>
			<ScrollView
				style={styles.root}
				contentContainerStyle={styles.scroll}
				keyboardShouldPersistTaps="handled"
			>
				{onBack !== undefined ? (
					<Pressable style={styles.backButton} onPress={onBack}>
						<Ionicons name="chevron-back" size={18} color={colors.accent} />
						<Text style={styles.link}>{t("Back to profile")}</Text>
					</Pressable>
				) : null}
				<View style={styles.brand}>
					<View style={styles.logoBadge}>
						<Ionicons name="chatbubbles" size={30} color={colors.accent} />
					</View>
					<Text style={styles.title}>Fast Chat</Text>
				</View>
				<View style={styles.form}>
					{step === "email" ? (
						<>
							<Text style={styles.hint}>{t("Sign in with your email")}</Text>
							<AuthInput
								icon="mail-outline"
								label={t("login.email")}
								testID="login-email"
								placeholder={t("you@example.com")}
								keyboardType="email-address"
								value={email}
								onChangeText={setEmail}
								editable={!busy}
							/>
							<AuthButton
								testID="login-send-code"
								label={t("Send code")}
								busy={busy}
								disabled={busy || email.trim() === ""}
								onPress={() => {
									void requestCode();
								}}
							/>
						</>
					) : null}
					{step === "code" ? (
						<>
							<Text style={styles.hint}>
								{t("Code sent to {{email}}", { email: email.trim() })}
							</Text>
							{debugCode !== null ? (
								<Text style={styles.debug}>
									{t("Dev code: {{code}}", { code: debugCode })}
								</Text>
							) : null}
							<AuthInput
								icon="keypad-outline"
								label={t("6-digit code")}
								testID="login-code"
								placeholder={t("6-digit code")}
								keyboardType="number-pad"
								maxLength={6}
								value={code}
								onChangeText={(value) => setCode(value.replace(/[^0-9]/g, ""))}
								editable={!busy}
							/>
							<AuthButton
								testID="login-verify"
								label={t("Verify")}
								busy={busy}
								disabled={busy || code.length < 6}
								onPress={() => {
									void submitCode();
								}}
							/>
							<View style={styles.linkRow}>
								<Pressable
									disabled={busy}
									style={styles.secondaryLink}
									onPress={() => {
										setStep("email");
										setCode("");
										setError(null);
									}}
								>
									<Text style={styles.link}>{t("Change email")}</Text>
								</Pressable>
								<Pressable
									testID="login-resend"
									disabled={busy || resendIn > 0}
									style={[
										styles.secondaryLink,
										resendIn > 0 ? styles.linkDisabled : null,
									]}
									onPress={() => {
										void requestCode(true);
									}}
								>
									<Text style={styles.link}>
										{resendIn > 0
											? `${t("Send code")} (${resendIn})`
											: t("Send code")}
									</Text>
								</Pressable>
							</View>
						</>
					) : null}
					{step === "nick" ? (
						<>
							<Text style={styles.hint}>{t("Choose a username")}</Text>
							<AuthInput
								icon="person-outline"
								label={t("username")}
								testID="login-nick"
								placeholder={t("username")}
								keyboardType="default"
								value={nick}
								onChangeText={setNick}
								editable={!busy}
							/>
							<AuthInput
								icon="id-card-outline"
								label={t("login.displayName")}
								testID="login-display-name"
								placeholder={t("login.displayName")}
								keyboardType="default"
								maxLength={64}
								value={displayName}
								onChangeText={setDisplayName}
								editable={!busy}
							/>
							<AuthButton
								testID="login-create-account"
								label={t("Create account")}
								busy={busy}
								disabled={busy || nick.trim().length < 3}
								onPress={() => {
									void submitNick();
								}}
							/>
						</>
					) : null}
					{error !== null ? <Text style={styles.error}>{error}</Text> : null}
					<View style={styles.languageRow}>
						<Pressable
							style={[
								styles.languageChip,
								locale === "en" ? styles.languageChipActive : null,
							]}
							onPress={() => chooseLanguage("en")}
						>
							<Text style={styles.languageText}>English</Text>
						</Pressable>
						<Pressable
							style={[
								styles.languageChip,
								locale === "ru" ? styles.languageChipActive : null,
							]}
							onPress={() => chooseLanguage("ru")}
						>
							<Text style={styles.languageText}>Русский</Text>
						</Pressable>
					</View>
				</View>
			</ScrollView>
		</KeyboardScreen>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: colors.bg },
	scroll: {
		flexGrow: 1,
		justifyContent: "center",
		paddingHorizontal: spacing.xl,
		paddingVertical: spacing.xl,
		gap: spacing.xl,
	},
	backButton: {
		flexDirection: "row",
		alignItems: "center",
		alignSelf: "flex-start",
		gap: 2,
		paddingVertical: 4,
	},
	brand: { alignItems: "center", gap: spacing.sm },
	logoBadge: {
		width: 64,
		height: 64,
		borderRadius: 20,
		backgroundColor: colors.surfaceRaised,
		alignItems: "center",
		justifyContent: "center",
	},
	title: {
		color: colors.text,
		fontSize: fontSizes.title,
		fontWeight: "700",
		letterSpacing: -0.3,
	},
	form: { gap: spacing.sm },
	hint: {
		color: colors.text,
		fontSize: fontSizes.lg,
		fontWeight: "600",
		textAlign: "center",
	},
	label: {
		color: colors.muted,
		fontSize: fontSizes.xs,
		fontWeight: "700",
		textTransform: "uppercase",
		letterSpacing: 0.5,
		paddingLeft: 2,
		marginTop: spacing.xs,
	},
	debug: { color: colors.warning, fontSize: fontSizes.sm },
	inputWrap: {
		flexDirection: "row",
		alignItems: "center",
		gap: spacing.sm,
		backgroundColor: colors.surface,
		borderRadius: radii.md,
		borderWidth: 1,
		borderColor: colors.border,
		paddingHorizontal: spacing.md,
	},
	input: {
		flex: 1,
		color: colors.text,
		paddingVertical: 13,
		fontSize: fontSizes.md,
	},
	button: {
		backgroundColor: colors.accentStrong,
		borderRadius: radii.md,
		paddingVertical: 14,
		alignItems: "center",
		marginTop: spacing.xs,
	},
	buttonDisabled: { opacity: 0.45 },
	pressed: { opacity: 0.8 },
	buttonText: { color: "#fff", fontSize: fontSizes.md, fontWeight: "700" },
	linkRow: { flexDirection: "row", justifyContent: "space-between" },
	secondaryLink: { alignItems: "center", paddingVertical: 6 },
	linkDisabled: { opacity: 0.45 },
	link: { color: colors.accent, textAlign: "center", paddingVertical: 4 },
	languageRow: {
		flexDirection: "row",
		justifyContent: "center",
		gap: spacing.sm,
		marginTop: spacing.md,
	},
	languageChip: {
		backgroundColor: colors.surface,
		borderRadius: radii.md,
		paddingHorizontal: spacing.md,
		paddingVertical: spacing.sm,
	},
	languageChipActive: { backgroundColor: colors.accentStrong },
	languageText: {
		color: colors.text,
		fontSize: fontSizes.sm,
		fontWeight: "600",
	},
	error: {
		color: colors.dangerSoft,
		fontSize: fontSizes.sm,
		textAlign: "center",
	},
});

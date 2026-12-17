import { useState } from "react";
import {
	ActivityIndicator,
	KeyboardAvoidingView,
	Platform,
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
import { useI18n } from "../i18n/store.ts";
import { getMobileDeviceInfo } from "../platform/device.ts";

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

export function LoginScreen({ session, onAccount, onBack }: LoginScreenProps) {
	const { t } = useI18n();
	const fail = (err: unknown) => {
		setError(err instanceof Error ? t(err.message) : t(REQUEST_FAILED_KEY));
	};
	const [step, setStep] = useState<Step>("email");
	const [email, setEmail] = useState("");
	const [code, setCode] = useState("");
	const [nick, setNick] = useState("");
	const [setupToken, setSetupToken] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [debugCode, setDebugCode] = useState<string | null>(null);

	async function requestCode() {
		const trimmed = email.trim().toLowerCase();
		if (trimmed === "" || busy) return;
		setBusy(true);
		setError(null);
		try {
			const { debugCode: debug } = await session.loginRequest(trimmed);
			if (debug !== undefined) setDebugCode(debug);
			setStep("code");
		} catch (err) {
			fail(err);
		} finally {
			setBusy(false);
		}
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
				trimmed,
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
		<KeyboardAvoidingView
			style={styles.flex}
			behavior={Platform.OS === "ios" ? "padding" : undefined}
		>
			<ScrollView contentContainerStyle={styles.scroll}>
				<View style={styles.card}>
					{onBack !== undefined ? (
						<Pressable style={styles.backButton} onPress={onBack}>
							<Text style={styles.link}>{t("Back to profile")}</Text>
						</Pressable>
					) : null}
					<Text style={styles.title}>Fast Chat</Text>
					{step === "email" ? (
						<>
							<Text style={styles.hint}>{t("Sign in with your email")}</Text>
							<TextInput
								testID="login-email"
								style={styles.input}
								placeholder={t("you@example.com")}
								placeholderTextColor="#6b7280"
								autoCapitalize="none"
								keyboardType="email-address"
								value={email}
								onChangeText={setEmail}
								editable={!busy}
							/>
							<Pressable
								testID="login-send-code"
								style={styles.button}
								disabled={busy || email.trim() === ""}
								onPress={() => {
									void requestCode();
								}}
							>
								{busy ? (
									<ActivityIndicator color="#fff" />
								) : (
									<Text style={styles.buttonText}>{t("Send code")}</Text>
								)}
							</Pressable>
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
							<TextInput
								testID="login-code"
								style={styles.input}
								placeholder={t("6-digit code")}
								placeholderTextColor="#6b7280"
								keyboardType="number-pad"
								maxLength={6}
								value={code}
								onChangeText={(value) => setCode(value.replace(/[^0-9]/g, ""))}
								editable={!busy}
							/>
							<Pressable
								testID="login-verify"
								style={styles.button}
								disabled={busy || code.length < 6}
								onPress={() => {
									void submitCode();
								}}
							>
								{busy ? (
									<ActivityIndicator color="#fff" />
								) : (
									<Text style={styles.buttonText}>{t("Verify")}</Text>
								)}
							</Pressable>
							<Pressable
								disabled={busy}
								onPress={() => {
									setStep("email");
									setCode("");
									setError(null);
								}}
							>
								<Text style={styles.link}>{t("Change email")}</Text>
							</Pressable>
						</>
					) : null}
					{step === "nick" ? (
						<>
							<Text style={styles.hint}>{t("Choose a username")}</Text>
							<TextInput
								testID="login-nick"
								style={styles.input}
								placeholder={t("username")}
								placeholderTextColor="#6b7280"
								autoCapitalize="none"
								value={nick}
								onChangeText={setNick}
								editable={!busy}
							/>
							<Pressable
								testID="login-create-account"
								style={styles.button}
								disabled={busy || nick.trim().length < 3}
								onPress={() => {
									void submitNick();
								}}
							>
								{busy ? (
									<ActivityIndicator color="#fff" />
								) : (
									<Text style={styles.buttonText}>{t("Create account")}</Text>
								)}
							</Pressable>
						</>
					) : null}
					{error !== null ? <Text style={styles.error}>{error}</Text> : null}
				</View>
			</ScrollView>
		</KeyboardAvoidingView>
	);
}

const styles = StyleSheet.create({
	flex: { flex: 1, backgroundColor: "#0f1115" },
	scroll: { flexGrow: 1, justifyContent: "center", padding: 20 },
	card: {
		backgroundColor: "#1a1d24",
		borderRadius: 16,
		padding: 22,
		gap: 14,
	},
	title: { color: "#f4f6fb", fontSize: 28, fontWeight: "700" },
	backButton: { alignSelf: "flex-start" },
	hint: { color: "#aeb6c8", fontSize: 14 },
	debug: { color: "#f3b562", fontSize: 13 },
	input: {
		backgroundColor: "#11141a",
		color: "#f4f6fb",
		borderRadius: 10,
		paddingHorizontal: 14,
		paddingVertical: 12,
		fontSize: 16,
	},
	button: {
		backgroundColor: "#3b82f6",
		borderRadius: 10,
		paddingVertical: 13,
		alignItems: "center",
	},
	buttonText: { color: "#fff", fontSize: 16, fontWeight: "600" },
	link: { color: "#7aa2ff", textAlign: "center", paddingVertical: 6 },
	error: { color: "#ff8a8a", fontSize: 14, textAlign: "center" },
});

import { hasPinLock } from "@fastchat/shared/e2ee/keys";
import {
	disableLocalPin,
	enableLocalPin,
	isWeakLocalPin,
	LOCAL_PIN_PATTERN,
	LocalLockThrottledError,
	requestLocalLock,
	unlockLocalPin,
	WeakLocalPinError,
} from "@fastchat/shared/e2ee/localLock";
import {
	DEFAULT_LOCK_SETTINGS,
	getLocalLockSettings,
	type LocalLockSettings,
	setLocalLockSettings,
} from "@fastchat/shared/e2ee/localLockSettings";
import { useCallback, useEffect, useState } from "react";
import {
	ActivityIndicator,
	Alert,
	Pressable,
	StyleSheet,
	Switch,
	Text,
	TextInput,
	View,
} from "react-native";
import { useLocalLockRevision } from "../../../app/hooks/useLocalLockRevision.ts";
import { translate, useI18n } from "../../../i18n/store.ts";

function errorMessage(error: unknown): string {
	if (error instanceof WeakLocalPinError) return translate("PIN is too weak");
	if (error instanceof LocalLockThrottledError) {
		return translate("Too many attempts. Retry in {{seconds}}s", {
			seconds: error.retryAfterSeconds,
		});
	}
	if (error instanceof Error) {
		if (error.message === "wrong password") return translate("Wrong PIN");
		return error.message;
	}
	return translate("Request failed");
}

// eslint-disable-next-line max-lines-per-function -- PIN setup, disable confirmation and background toggle share one card.
export function LocalPinSection({ locked }: { locked: boolean }) {
	const { t } = useI18n();
	const [pinEnabled, setPinEnabled] = useState(false);
	const [pin, setPin] = useState("");
	const [confirm, setConfirm] = useState("");
	const [disablePin, setDisablePin] = useState("");
	const [confirmingDisable, setConfirmingDisable] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [settings, setSettings] = useState<LocalLockSettings>(
		DEFAULT_LOCK_SETTINGS,
	);
	const lockRevision = useLocalLockRevision();

	useEffect(() => {
		void lockRevision;
		let alive = true;
		void hasPinLock()
			.then((value) => {
				if (alive) setPinEnabled(value);
			})
			.catch(() => undefined);
		void getLocalLockSettings()
			.then((value) => {
				if (alive) setSettings(value);
			})
			.catch(() => undefined);
		return () => {
			alive = false;
		};
	}, [lockRevision]);

	const updateSettings = useCallback(
		(patch: Partial<LocalLockSettings>) => {
			const next = { ...settings, ...patch };
			setSettings(next);
			void setLocalLockSettings(next).catch(() => {
				setSettings(settings);
				setError(t("Could not save lock settings"));
			});
		},
		[settings, t],
	);

	async function run(action: () => Promise<void>): Promise<void> {
		if (busy) return;
		setBusy(true);
		setError(null);
		setNotice(null);
		try {
			await action();
		} catch (err) {
			setError(errorMessage(err));
		} finally {
			setBusy(false);
		}
	}

	const canEnable =
		LOCAL_PIN_PATTERN.test(pin) &&
		pin === confirm &&
		!isWeakLocalPin(pin) &&
		!locked;

	return (
		<View style={styles.card}>
			<Text style={styles.cardTitle}>{t("Local PIN lock")}</Text>
			<Text style={styles.meta}>
				{t(
					"Wraps the local master key with a 6-digit PIN. A server key backup is recommended before enabling it.",
				)}
			</Text>
			{pinEnabled ? (
				<>
					<Text style={styles.meta}>
						{t("Local PIN is enabled.")}{" "}
						{locked ? t("Keys are locked.") : t("Keys are unlocked.")}
					</Text>
					{confirmingDisable ? (
						<>
							<TextInput
								style={styles.input}
								placeholder={t("Current PIN")}
								placeholderTextColor="#6b7280"
								keyboardType="number-pad"
								secureTextEntry
								maxLength={6}
								value={disablePin}
								onChangeText={(value) =>
									setDisablePin(value.replace(/\D/g, "").slice(0, 6))
								}
								editable={!busy}
							/>
							<Pressable
								style={styles.secondaryButton}
								disabled={busy || disablePin.length !== 6}
								onPress={() => {
									void run(async () => {
										await unlockLocalPin(disablePin);
										await disableLocalPin();
										setPinEnabled(false);
										setConfirmingDisable(false);
										setDisablePin("");
										setNotice(t("Local PIN disabled"));
									});
								}}
							>
								<Text style={styles.secondaryButtonText}>
									{t("Confirm disable PIN")}
								</Text>
							</Pressable>
							<Pressable
								style={styles.secondaryButton}
								disabled={busy}
								onPress={() => {
									setConfirmingDisable(false);
									setDisablePin("");
								}}
							>
								<Text style={styles.secondaryButtonText}>{t("Cancel")}</Text>
							</Pressable>
						</>
					) : (
						<Pressable
							style={styles.secondaryButton}
							disabled={busy || locked}
							onPress={() => {
								Alert.alert(
									t("Disable local PIN?"),
									t(
										"Disable the PIN? The master key will be stored unencrypted on this device again.",
									),
									[
										{ text: t("Cancel"), style: "cancel" },
										{
											text: t("Disable local PIN"),
											style: "destructive",
											onPress: () => setConfirmingDisable(true),
										},
									],
								);
							}}
						>
							<Text style={styles.secondaryButtonText}>
								{t("Disable local PIN")}
							</Text>
						</Pressable>
					)}
					<Pressable
						style={styles.secondaryButton}
						disabled={busy || locked}
						onPress={() => {
							requestLocalLock(false);
							setNotice(t("Locked"));
						}}
					>
						<Text style={styles.secondaryButtonText}>{t("Lock now")}</Text>
					</Pressable>
				</>
			) : (
				<>
					<TextInput
						style={styles.input}
						placeholder={t("New 6-digit PIN")}
						placeholderTextColor="#6b7280"
						keyboardType="number-pad"
						secureTextEntry
						maxLength={6}
						value={pin}
						onChangeText={(value) =>
							setPin(value.replace(/\D/g, "").slice(0, 6))
						}
						editable={!busy}
					/>
					<TextInput
						style={styles.input}
						placeholder={t("Confirm PIN")}
						placeholderTextColor="#6b7280"
						keyboardType="number-pad"
						secureTextEntry
						maxLength={6}
						value={confirm}
						onChangeText={(value) =>
							setConfirm(value.replace(/\D/g, "").slice(0, 6))
						}
						editable={!busy}
					/>
					<Pressable
						style={styles.primaryButton}
						disabled={!canEnable || busy}
						onPress={() => {
							void run(async () => {
								await enableLocalPin(pin);
								setPinEnabled(true);
								setPin("");
								setConfirm("");
								setNotice(t("Local PIN enabled"));
							});
						}}
					>
						{busy ? (
							<ActivityIndicator color="#fff" />
						) : (
							<Text style={styles.primaryButtonText}>
								{t("Enable local PIN")}
							</Text>
						)}
					</Pressable>
				</>
			)}
			{pinEnabled ? (
				<View style={styles.switchRow}>
					<Text style={styles.meta}>
						{t("Lock when app goes to background")}
					</Text>
					<Switch
						value={settings.backgroundMs === 0}
						onValueChange={(value) =>
							updateSettings({ backgroundMs: value ? 0 : null })
						}
					/>
				</View>
			) : null}
			{error !== null ? <Text style={styles.error}>{error}</Text> : null}
			{notice !== null ? <Text style={styles.notice}>{notice}</Text> : null}
		</View>
	);
}

const styles = StyleSheet.create({
	card: {
		marginHorizontal: 12,
		backgroundColor: "#1a1d24",
		borderRadius: 14,
		padding: 16,
		gap: 8,
	},
	cardTitle: { color: "#f4f6fb", fontSize: 16, fontWeight: "700" },
	meta: { color: "#8f98ab", fontSize: 12, flex: 1 },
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
		paddingVertical: 11,
		alignItems: "center",
	},
	primaryButtonText: { color: "#fff", fontSize: 14, fontWeight: "600" },
	secondaryButton: {
		backgroundColor: "#1f2430",
		borderRadius: 10,
		paddingVertical: 10,
		alignItems: "center",
	},
	secondaryButtonText: { color: "#cdd5e4", fontSize: 14, fontWeight: "600" },
	switchRow: { flexDirection: "row", alignItems: "center", gap: 10 },
	error: { color: "#ff8a8a", fontSize: 13 },
	notice: { color: "#8fd19e", fontSize: 13 },
});

import { unlockLocalPin } from "@fastchat/shared/e2ee/localLock";
import { useState } from "react";
import {
	ActivityIndicator,
	Pressable,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { useI18n } from "../i18n/store.ts";

interface LockScreenProps {
	onForgot: () => void;
}

function errorMessage(error: unknown): string {
	if (error instanceof Error) {
		if (error.message === "wrong password") return "Wrong PIN";
		if (error.message.includes("too many wrong PIN")) return error.message;
		return error.message;
	}
	return "Could not unlock";
}

export function LockScreen({ onForgot }: LockScreenProps) {
	const { t } = useI18n();

	const [pin, setPin] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function unlock(): Promise<void> {
		if (busy || pin.length !== 6) return;
		setBusy(true);
		setError(null);
		try {
			await unlockLocalPin(pin);
			setPin("");
		} catch (err) {
			const raw = errorMessage(err);
			setError(
				raw === "Wrong PIN" || raw === "Could not unlock"
					? t(raw)
					: raw.includes("too many wrong PIN")
						? t("Too many wrong PIN attempts")
						: raw,
			);
		} finally {
			setBusy(false);
		}
	}

	return (
		<View style={styles.root}>
			<View style={styles.card}>
				<Text style={styles.title}>{t("Locked")}</Text>
				<Text style={styles.hint}>
					{t("Enter your 6-digit PIN to unlock local encryption keys.")}
				</Text>
				<TextInput
					testID="lock-pin"
					style={styles.input}
					placeholder={t("PIN")}
					placeholderTextColor="#6b7280"
					keyboardType="number-pad"
					secureTextEntry
					maxLength={6}
					value={pin}
					onChangeText={(next) => setPin(next.replace(/\D/g, "").slice(0, 6))}
					editable={!busy}
				/>
				<Pressable
					style={styles.button}
					disabled={busy || pin.length !== 6}
					onPress={() => {
						void unlock();
					}}
				>
					{busy ? (
						<ActivityIndicator color="#fff" />
					) : (
						<Text style={styles.buttonText}>{t("Unlock")}</Text>
					)}
				</Pressable>
				{error !== null ? <Text style={styles.error}>{error}</Text> : null}
				<Pressable testID="lock-forgot" onPress={onForgot} disabled={busy}>
					<Text style={styles.link}>{t("Forgot PIN")}</Text>
				</Pressable>
			</View>
		</View>
	);
}

const styles = StyleSheet.create({
	root: {
		flex: 1,
		backgroundColor: "#0f1115",
		justifyContent: "center",
		padding: 20,
	},
	card: {
		backgroundColor: "#1a1d24",
		borderRadius: 16,
		padding: 22,
		gap: 12,
	},
	title: { color: "#f4f6fb", fontSize: 24, fontWeight: "700" },
	hint: { color: "#aeb6c8", fontSize: 13 },
	input: {
		backgroundColor: "#11141a",
		color: "#f4f6fb",
		borderRadius: 10,
		paddingHorizontal: 14,
		paddingVertical: 12,
		fontSize: 18,
		letterSpacing: 4,
	},
	button: {
		backgroundColor: "#3b82f6",
		borderRadius: 10,
		paddingVertical: 13,
		alignItems: "center",
	},
	buttonText: { color: "#fff", fontSize: 16, fontWeight: "600" },
	error: { color: "#ff8a8a", fontSize: 13 },
	link: { color: "#ff8a8a", fontSize: 13, textAlign: "center" },
});

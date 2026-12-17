import {
	KeyBackupSaveError,
	KeyPublishError,
	LocalLockEnabledError,
	rotateEncryptionKey,
	rotateSigningKey,
	StaleKeyStateError,
} from "@fastchat/shared/e2ee/keys";
import { useState } from "react";
import {
	ActivityIndicator,
	Pressable,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { translate, useI18n } from "../../../i18n/store.ts";

function errorMessage(error: unknown): string {
	if (error instanceof LocalLockEnabledError) {
		return translate("Disable local PIN before rotating keys");
	}
	if (error instanceof StaleKeyStateError) {
		return translate("Local key is stale; recover the backup first");
	}
	if (error instanceof KeyPublishError) {
		return translate("Could not publish the new public key");
	}
	if (error instanceof KeyBackupSaveError) {
		return translate("Backup password is invalid or backup could not be saved");
	}
	if (error instanceof Error) return error.message;
	return translate("Rotation failed");
}

export function RotationSection({
	token,
	lockEnabled,
}: {
	token: string;
	lockEnabled: boolean;
}) {
	const { t } = useI18n();
	const [password, setPassword] = useState("");
	const [busy, setBusy] = useState<"encryption" | "signing" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);

	async function rotate(kind: "encryption" | "signing"): Promise<void> {
		if (busy !== null || password === "") return;
		setBusy(kind);
		setError(null);
		setNotice(null);
		try {
			if (kind === "encryption") {
				await rotateEncryptionKey(token, password);
				setNotice(t("Encryption key rotated"));
			} else {
				await rotateSigningKey(token, password);
				setNotice(t("Signing identity rotated"));
			}
			setPassword("");
		} catch (err) {
			setError(errorMessage(err));
		} finally {
			setBusy(null);
		}
	}

	return (
		<View style={styles.card}>
			<Text style={styles.cardTitle}>{t("Key rotation")}</Text>
			<Text style={styles.meta}>
				{t(
					"Rotate the master encryption key or the signing identity. Requires the current backup password.",
				)}
			</Text>
			{lockEnabled ? (
				<Text style={styles.error}>
					{t("Disable the local PIN before rotating keys.")}
				</Text>
			) : null}
			<TextInput
				style={styles.input}
				placeholder={t("Backup password")}
				placeholderTextColor="#6b7280"
				secureTextEntry
				autoCapitalize="none"
				value={password}
				onChangeText={setPassword}
				editable={busy === null}
			/>
			<View style={styles.row}>
				<Pressable
					style={styles.button}
					disabled={busy !== null || password === "" || lockEnabled}
					onPress={() => {
						void rotate("encryption");
					}}
				>
					{busy === "encryption" ? (
						<ActivityIndicator color="#fff" />
					) : (
						<Text style={styles.buttonText}>{t("Rotate encryption")}</Text>
					)}
				</Pressable>
				<Pressable
					style={styles.button}
					disabled={busy !== null || password === "" || lockEnabled}
					onPress={() => {
						void rotate("signing");
					}}
				>
					{busy === "signing" ? (
						<ActivityIndicator color="#fff" />
					) : (
						<Text style={styles.buttonText}>{t("Rotate signing")}</Text>
					)}
				</Pressable>
			</View>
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
	meta: { color: "#8f98ab", fontSize: 12 },
	input: {
		backgroundColor: "#11141a",
		color: "#f4f6fb",
		borderRadius: 10,
		paddingHorizontal: 14,
		paddingVertical: 11,
		fontSize: 15,
	},
	row: { flexDirection: "row", gap: 8 },
	button: {
		flex: 1,
		backgroundColor: "#1f2430",
		borderRadius: 10,
		paddingVertical: 11,
		alignItems: "center",
	},
	buttonText: { color: "#cdd5e4", fontSize: 12, fontWeight: "600" },
	error: { color: "#ff8a8a", fontSize: 13 },
	notice: { color: "#8fd19e", fontSize: 13 },
});

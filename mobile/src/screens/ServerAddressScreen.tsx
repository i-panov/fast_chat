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
import { useI18n } from "../i18n/store.ts";
import {
	formatVersionFooter,
	mobileClientVersion,
} from "../platform/appVersion.ts";
import {
	normalizeServerAddress,
	type ServerAddressStore,
	saveServerAddress,
} from "../platform/serverAddress.ts";

interface ServerAddressScreenProps {
	store: ServerAddressStore;
	onSaved: (address: string) => void;
	// Optional override for tests / dev builds.
	verify?: (address: string) => Promise<boolean>;
}

async function defaultVerify(address: string): Promise<boolean> {
	try {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 8000);
		try {
			const response = await fetch(`${address}/api/config`, {
				signal: controller.signal,
			});
			return response.ok;
		} finally {
			clearTimeout(timer);
		}
	} catch {
		return false;
	}
}

export function ServerAddressScreen({
	store,
	onSaved,
	verify = defaultVerify,
}: ServerAddressScreenProps) {
	const { t } = useI18n();
	const [value, setValue] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function submit(): Promise<void> {
		if (busy) return;
		const normalized = normalizeServerAddress(value);
		if (normalized === null) {
			setError(t("Invalid server address"));
			return;
		}
		setBusy(true);
		setError(null);
		try {
			const ok = await verify(normalized);
			if (!ok) {
				setError(t("Could not reach server"));
				return;
			}
			const saved = await saveServerAddress(store, normalized);
			if (saved === null) {
				setError(t("Invalid server address"));
				return;
			}
			onSaved(saved);
		} catch {
			setError(t("Could not reach server"));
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
					<Text style={styles.title}>Fast Chat</Text>
					<Text style={styles.hint}>{t("Server address")}</Text>
					<Text style={styles.detail}>
						{t("Enter the address of your Fast Chat server")}
					</Text>
					<TextInput
						testID="server-address"
						style={styles.input}
						placeholder="https://chat.example.com"
						placeholderTextColor="#6b7280"
						autoCapitalize="none"
						autoCorrect={false}
						keyboardType="url"
						value={value}
						onChangeText={(next) => {
							setValue(next);
							setError(null);
						}}
						editable={!busy}
					/>
					<Pressable
						testID="server-address-save"
						style={styles.button}
						disabled={busy || value.trim() === ""}
						onPress={() => {
							void submit();
						}}
					>
						{busy ? (
							<ActivityIndicator color="#fff" />
						) : (
							<Text style={styles.buttonText}>{t("Continue")}</Text>
						)}
					</Pressable>
					{error !== null ? <Text style={styles.error}>{error}</Text> : null}
					<Text style={styles.version}>
						{formatVersionFooter(mobileClientVersion(), null)}
					</Text>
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
	hint: { color: "#aeb6c8", fontSize: 14 },
	detail: { color: "#8f98ab", fontSize: 13 },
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
	error: { color: "#ff8a8a", fontSize: 14, textAlign: "center" },
	version: { color: "#6b7280", fontSize: 12, textAlign: "center" },
});

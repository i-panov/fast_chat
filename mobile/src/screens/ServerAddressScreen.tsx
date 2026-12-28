import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import {
	ActivityIndicator,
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
import { colors, fontSizes, radii, spacing } from "../platform/theme.ts";
import { AuthLanguageButton } from "./common/AuthLanguageButton.tsx";
import { KeyboardScreen } from "./common/KeyboardScreen.tsx";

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
		<KeyboardScreen>
			<ScrollView
				style={styles.root}
				contentContainerStyle={styles.scroll}
				keyboardShouldPersistTaps="handled"
			>
				<View style={styles.topRow}>
					<View />
					<AuthLanguageButton />
				</View>
				<View style={styles.brand}>
					<View style={styles.logoBadge}>
						<Ionicons name="chatbubbles" size={30} color={colors.accent} />
					</View>
					<Text style={styles.brandTitle}>Fast Chat</Text>
					<Text style={styles.title}>{t("Server address")}</Text>
					<Text style={styles.detail}>
						{t("Enter the address of your Fast Chat server")}
					</Text>
				</View>
				<View style={styles.form}>
					<Text style={styles.label}>{t("Server address")}</Text>
					<View style={styles.inputWrap}>
						<Ionicons name="globe-outline" size={18} color={colors.mutedSoft} />
						<TextInput
							testID="server-address"
							style={styles.input}
							placeholder="https://chat.example.com"
							placeholderTextColor={colors.mutedSoft}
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
					</View>
					<Pressable
						testID="server-address-save"
						style={({ pressed }) => [
							styles.button,
							busy || value.trim() === "" ? styles.buttonDisabled : null,
							pressed && styles.pressed,
						]}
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
				</View>
				<Text style={styles.version}>
					{formatVersionFooter(mobileClientVersion(), null)}
				</Text>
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
	topRow: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
	},
	brand: { alignItems: "center", gap: spacing.xs },
	logoBadge: {
		width: 64,
		height: 64,
		borderRadius: 20,
		backgroundColor: colors.surfaceRaised,
		alignItems: "center",
		justifyContent: "center",
		marginBottom: spacing.sm,
	},
	brandTitle: {
		color: colors.text,
		fontSize: fontSizes.title,
		fontWeight: "700",
		letterSpacing: -0.3,
	},
	title: {
		color: colors.text,
		fontSize: fontSizes.md,
		fontWeight: "600",
		marginTop: spacing.sm,
	},
	detail: {
		color: colors.mutedSoft,
		fontSize: fontSizes.sm,
		textAlign: "center",
		paddingHorizontal: spacing.sm,
	},
	form: { gap: spacing.sm },
	label: {
		color: colors.muted,
		fontSize: fontSizes.xs,
		fontWeight: "700",
		textTransform: "uppercase",
		letterSpacing: 0.5,
		paddingLeft: 2,
	},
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
	error: {
		color: colors.dangerSoft,
		fontSize: fontSizes.sm,
		textAlign: "center",
	},
	version: {
		color: colors.mutedSoft,
		fontSize: fontSizes.xs,
		textAlign: "center",
	},
});

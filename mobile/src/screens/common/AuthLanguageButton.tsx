import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import { Pressable, StyleSheet } from "react-native";
import { persistLocalePreference } from "../../i18n/persistence.ts";
import { useI18n } from "../../i18n/store.ts";
import { expoSecureValueStore } from "../../platform/expoSecureStore.ts";
import { colors, radii } from "../../platform/theme.ts";
import {
	type SettingsActionOption,
	SettingsActionSheet,
} from "../settings/components/SettingsActionSheet.tsx";

// Compact language switcher for pre-login screens. The full row lives in
// Profile; before sign-in only an icon is needed to escape a wrong locale.
export function AuthLanguageButton() {
	const { t, locale, setLocale } = useI18n();
	const [open, setOpen] = useState(false);

	function choose(next: "en" | "ru"): void {
		setLocale(next);
		void persistLocalePreference(next, expoSecureValueStore);
		setOpen(false);
	}

	const options: SettingsActionOption[] = [
		{
			id: "language-en",
			label: "English",
			icon: "language-outline",
			selected: locale === "en",
			onPress: () => choose("en"),
		},
		{
			id: "language-ru",
			label: "Русский",
			icon: "language-outline",
			selected: locale === "ru",
			onPress: () => choose("ru"),
		},
	];

	return (
		<>
			<Pressable
				testID="auth-language"
				style={styles.button}
				hitSlop={8}
				accessibilityRole="button"
				accessibilityLabel={t("Language")}
				onPress={() => setOpen(true)}
			>
				<Ionicons name="language-outline" size={20} color={colors.text} />
			</Pressable>
			<SettingsActionSheet
				visible={open}
				title={t("Language")}
				options={options}
				onClose={() => setOpen(false)}
			/>
		</>
	);
}

const styles = StyleSheet.create({
	button: {
		width: 40,
		height: 40,
		borderRadius: radii.pill,
		backgroundColor: colors.surfaceRaised,
		borderWidth: 1,
		borderColor: colors.border,
		alignItems: "center",
		justifyContent: "center",
	},
});

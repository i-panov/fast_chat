import { pressBotCallback } from "@fastchat/shared/api";
import type { InlineKeyboardMarkup } from "@fastchat/shared/types/api";
import { useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "../../i18n/store.ts";

interface InlineKeyboardProps {
	token: string;
	chatId: string;
	messageId: string;
	markup: InlineKeyboardMarkup;
}

function isHttpUrl(url: string | undefined): url is string {
	return (
		url !== undefined &&
		(url.startsWith("http://") || url.startsWith("https://"))
	);
}

export function InlineKeyboard({
	token,
	chatId,
	messageId,
	markup,
}: InlineKeyboardProps) {
	const { t } = useI18n();
	const [busyKey, setBusyKey] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const rows = Array.isArray(markup?.inline_keyboard)
		? markup.inline_keyboard
		: [];
	if (rows.length === 0) return null;

	const press = async (key: string, data: string): Promise<void> => {
		if (busyKey !== null) return;
		setBusyKey(key);
		setError(null);
		try {
			await pressBotCallback(token, chatId, messageId, data);
		} catch (err) {
			console.warn("bot callback failed", err);
			setError(t("error.send"));
		} finally {
			setBusyKey(null);
		}
	};

	return (
		<View style={styles.wrap} testID="inline-keyboard">
			{rows.map((row, rowIndex) => {
				const rowKey = `${rowIndex}:${row
					.map(
						(button) =>
							`${button.text}:${button.callback_data ?? button.url ?? ""}`,
					)
					.join("|")}`;
				return (
					<View key={rowKey} style={styles.row}>
						{row.map((button, buttonIndex) => {
							const key = `${rowIndex}-${buttonIndex}:${button.text}:${button.callback_data ?? button.url ?? ""}`;
							const disabled = busyKey !== null;
							if (isHttpUrl(button.url)) {
								return (
									<Pressable
										key={key}
										testID={`inline-keyboard-btn-${rowIndex}-${buttonIndex}`}
										style={[styles.button, disabled ? styles.disabled : null]}
										disabled={disabled}
										onPress={() => {
											void Linking.openURL(button.url ?? "");
										}}
									>
										<Text style={styles.buttonText}>{button.text}</Text>
									</Pressable>
								);
							}
							return (
								<Pressable
									key={key}
									testID={`inline-keyboard-btn-${rowIndex}-${buttonIndex}`}
									style={[styles.button, disabled ? styles.disabled : null]}
									disabled={disabled}
									onPress={() => {
										if (button.callback_data !== undefined) {
											void press(key, button.callback_data);
										}
									}}
								>
									<Text style={styles.buttonText}>
										{busyKey === key ? "…" : button.text}
									</Text>
								</Pressable>
							);
						})}
					</View>
				);
			})}
			{error !== null ? <Text style={styles.error}>{error}</Text> : null}
		</View>
	);
}

const styles = StyleSheet.create({
	wrap: { gap: 4, marginTop: 6 },
	row: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
	button: {
		backgroundColor: "#1f2430",
		borderRadius: 8,
		paddingHorizontal: 10,
		paddingVertical: 6,
		borderWidth: 1,
		borderColor: "#2f3a52",
	},
	disabled: { opacity: 0.5 },
	buttonText: { color: "#9fc0ff", fontSize: 12, fontWeight: "600" },
	error: { color: "#ff6b6b", fontSize: 11 },
});

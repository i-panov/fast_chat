import { pressBotCallback } from "@fastchat/shared/api";
import type { InlineKeyboardMarkup } from "@fastchat/shared/types/api";
import {
	inlineKeyboardButtonKind,
	inlineKeyboardButtonWeight,
	inlineKeyboardRows,
} from "@fastchat/shared/utils/inlineKeyboard";
import { useState } from "react";
import {
	ActivityIndicator,
	Linking,
	Pressable,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useI18n } from "../../i18n/store.ts";

interface InlineKeyboardProps {
	token: string;
	chatId: string;
	messageId: string;
	markup: InlineKeyboardMarkup;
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
	const rows = inlineKeyboardRows(markup);
	if (rows.length === 0) return null;

	const safeUrl = (url: string | undefined): string | null => {
		if (url === undefined) return null;
		return /^https?:\/\//i.test(url) ? url : null;
	};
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
				const rowKey = row
					.map(
						(button) =>
							`${button.text}:${button.callback_data ?? button.url ?? ""}`,
					)
					.join("|");
				return (
					<View key={rowKey} style={styles.row}>
						{row.map((button, buttonIndex) => {
							const key = `${rowKey}:${button.text}`;
							const disabled = busyKey !== null;
							const kind = inlineKeyboardButtonKind(button);
							const testID = `inline-keyboard-btn-${rowIndex}-${buttonIndex}`;
							return (
								<Pressable
									key={key}
									testID={testID}
									accessibilityRole="button"
									accessibilityLabel={button.text}
									style={[
										styles.button,
										{ flexGrow: inlineKeyboardButtonWeight(button.text) },
										disabled || kind === "none" ? styles.disabled : null,
									]}
									disabled={
										disabled ||
										kind === "none" ||
										(kind === "url" && safeUrl(button.url) === null)
									}
									onPress={() => {
										if (kind === "url") {
											const url = safeUrl(button.url);
											if (url !== null) void Linking.openURL(url);
											return;
										}
										if (kind === "callback" && button.callback_data) {
											void press(key, button.callback_data);
										}
									}}
								>
									{busyKey === key ? (
										<ActivityIndicator size="small" color="#bcd2ff" />
									) : (
										<Text style={styles.buttonText}>{button.text}</Text>
									)}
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
	wrap: { gap: 6, marginTop: 8, width: "100%" },
	row: {
		flexDirection: "row",
		flexWrap: "wrap",
		alignItems: "stretch",
		gap: 6,
		width: "100%",
	},
	button: {
		minHeight: 44,
		minWidth: 92,
		flexBasis: 0,
		backgroundColor: "#1f2a3d",
		borderRadius: 10,
		paddingHorizontal: 12,
		paddingVertical: 10,
		borderWidth: 1,
		borderColor: "#33415c",
		alignItems: "center",
		justifyContent: "center",
	},
	disabled: { opacity: 0.5 },
	buttonText: {
		color: "#bcd2ff",
		fontSize: 14,
		lineHeight: 18,
		fontWeight: "600",
		textAlign: "center",
	},
	error: { color: "#ff6b6b", fontSize: 12 },
});

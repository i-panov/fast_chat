import { Button, Group, Stack } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { pressBotCallback } from "../../../api.ts";
import { useAuth } from "../../../hooks/useAuth.tsx";
import type {
	InlineKeyboardButton,
	InlineKeyboardMarkup,
} from "../../../types/api.ts";

interface Props {
	chatId: string;
	messageId: string;
	markup: InlineKeyboardMarkup;
}

export function InlineKeyboard({ chatId, messageId, markup }: Props) {
	const { activeAccount } = useAuth();
	const { t } = useTranslation();
	const [busy, setBusy] = useState<string | null>(null);

	async function press(key: string, data: string) {
		if (activeAccount === null || busy !== null) return;
		setBusy(key);
		try {
			await pressBotCallback(activeAccount.token, chatId, messageId, data);
		} catch (err) {
			// The user gets the generic send-failure text: the raw error
			// (address, token fragment, transport detail) stays in the log.
			console.error("bot callback failed", err);
			notifications.show({
				message: t("error.send"),
				color: "red",
			});
		} finally {
			setBusy(null);
		}
	}

	const rows: InlineKeyboardButton[][] = Array.isArray(markup?.inline_keyboard)
		? markup.inline_keyboard
		: [];

	return (
		<Stack gap={4} mt={6} aria-busy={busy !== null}>
			{rows.map((row) => (
				<Group
					key={row
						.map(
							(button) =>
								`${button.text}:${button.callback_data ?? button.url ?? ""}`,
						)
						.join("|")}
					gap={4}
					grow
				>
					{row.map((button) => {
						const key = `${button.text}:${button.callback_data ?? button.url ?? ""}`;
						const disabled = busy !== null;
						const isUrl =
							button.url !== undefined &&
							(button.url.startsWith("http://") ||
								button.url.startsWith("https://"));

						if (isUrl) {
							return (
								<Button
									key={key}
									component="a"
									href={disabled ? undefined : button.url}
									target="_blank"
									rel="noopener noreferrer"
									size="xs"
									variant="light"
									disabled={disabled}
									aria-disabled={disabled}
									onClick={(event) => {
										if (disabled) event.preventDefault();
									}}
								>
									{button.text}
								</Button>
							);
						}

						return (
							<Button
								key={key}
								size="xs"
								variant="light"
								disabled={disabled}
								loading={busy === key}
								onClick={() => {
									if (button.callback_data !== undefined) {
										void press(key, button.callback_data);
									}
								}}
							>
								{button.text}
							</Button>
						);
					})}
				</Group>
			))}
		</Stack>
	);
}

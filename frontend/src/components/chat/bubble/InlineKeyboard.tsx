import {
	inlineKeyboardButtonKind,
	inlineKeyboardButtonWeight,
	inlineKeyboardRows,
} from "@fastchat/shared/utils/inlineKeyboard";
import { Button, Stack } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { pressBotCallback } from "../../../api.ts";
import { useAuth } from "../../../hooks/useAuth.tsx";
import type { InlineKeyboardMarkup } from "../../../types/api.ts";

interface Props {
	chatId: string;
	messageId: string;
	markup: InlineKeyboardMarkup;
	variant?: "bubble" | "panel";
}

export function InlineKeyboard({
	chatId,
	messageId,
	markup,
	variant = "bubble",
}: Props) {
	const { activeAccount } = useAuth();
	const { t } = useTranslation();
	const [busy, setBusy] = useState<string | null>(null);
	const rows = inlineKeyboardRows(markup);
	const isPanel = variant === "panel";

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

	return (
		<Stack
			gap={isPanel ? 8 : 6}
			mt={isPanel ? 0 : 8}
			aria-busy={busy !== null}
			data-testid={isPanel ? "inline-keyboard-panel-buttons" : undefined}
			style={{ width: "100%" }}
		>
			{rows.map((row) => (
				<div
					key={row
						.map(
							(button) =>
								`${button.text}:${button.callback_data ?? button.url ?? ""}`,
						)
						.join("|")}
					style={{
						display: "flex",
						flexWrap: "wrap",
						alignItems: "stretch",
						gap: 6,
						width: "100%",
					}}
				>
					{row.map((button) => {
						const key = `${button.text}:${button.callback_data ?? button.url ?? ""}`;
						const disabled = busy !== null;
						const kind = inlineKeyboardButtonKind(button);
						const buttonStyles = {
							flexGrow: inlineKeyboardButtonWeight(button.text),
							flexBasis: isPanel ? 160 : 0,
							minWidth: isPanel ? 120 : 96,
							minHeight: isPanel ? 44 : 40,
							height: "auto",
							paddingInline: isPanel ? 16 : 12,
							paddingBlock: isPanel ? 10 : 8,
							whiteSpace: "normal" as const,
						};
						const labelStyles = {
							whiteSpace: "normal" as const,
							overflowWrap: "anywhere" as const,
							lineHeight: 1.25,
							textAlign: "center" as const,
						};

						if (kind === "url") {
							return (
								<Button
									key={key}
									component="a"
									href={disabled ? undefined : button.url}
									target="_blank"
									rel="noopener noreferrer"
									size="sm"
									variant="light"
									disabled={disabled}
									aria-disabled={disabled}
									styles={{ root: buttonStyles, label: labelStyles }}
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
								size="sm"
								variant="light"
								disabled={disabled || kind === "none"}
								loading={busy === key}
								styles={{ root: buttonStyles, label: labelStyles }}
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
				</div>
			))}
		</Stack>
	);
}

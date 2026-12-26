import type {
	InlineKeyboardButton,
	InlineKeyboardMarkup,
} from "../types/api.ts";

export type InlineKeyboardButtonKind = "url" | "callback" | "none";

export function isHttpUrl(url: string | undefined): url is string {
	return (
		typeof url === "string" &&
		(url.startsWith("http://") || url.startsWith("https://"))
	);
}

export function inlineKeyboardRows(
	markup: InlineKeyboardMarkup | null | undefined,
): InlineKeyboardButton[][] {
	if (markup === null || markup === undefined) return [];
	const rows = markup.inline_keyboard;
	if (!Array.isArray(rows)) return [];
	return rows.filter((row) => Array.isArray(row) && row.length > 0);
}

export function inlineKeyboardButtonKind(
	button: InlineKeyboardButton,
): InlineKeyboardButtonKind {
	if (isHttpUrl(button.url)) return "url";
	if (
		typeof button.callback_data === "string" &&
		button.callback_data.length > 0
	) {
		return "callback";
	}
	return "none";
}

// Longer labels get a proportionally wider cell in a Telegram-like row:
// wrap and touch-target sizing stay identical, only the flex weight changes.
export function inlineKeyboardButtonWeight(text: string): number {
	const length = Array.from(text.trim()).length;
	if (length <= 6) return 1;
	if (length <= 14) return 2;
	return 3;
}

export interface ActiveInlineKeyboard {
	messageId: string;
	markup: InlineKeyboardMarkup;
}

// activeInlineKeyboard returns the keyboard of the last message when that
// message carries a usable inline keyboard. The composer shows it as a panel
// above the input, matching Telegram-style bot UX; older message keyboards
// stay attached to their bubbles.
export function activeInlineKeyboard(
	messages: ReadonlyArray<{
		id: string;
		replyMarkup?: InlineKeyboardMarkup | null;
	}>,
): ActiveInlineKeyboard | null {
	const last = messages[messages.length - 1];
	if (last?.replyMarkup === undefined || last.replyMarkup === null) return null;
	if (inlineKeyboardRows(last.replyMarkup).length === 0) return null;
	return { messageId: last.id, markup: last.replyMarkup };
}

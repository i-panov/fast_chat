import { act } from "react";
import { Linking } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	findAllByText,
	findByTestId,
	pressByTestId,
	renderScreen,
} from "../../../../test/renderScreen.tsx";
import { InlineKeyboard } from "../../InlineKeyboard.tsx";

const TOKEN = "tok";
const CHAT_ID = "chat-1";
const MESSAGE_ID = "msg-1";
const DOCS_URL = "https://example.com/docs";
const BUTTON_0_0 = "inline-keyboard-btn-0-0";

const mocks = vi.hoisted(() => ({
	pressBotCallback: vi.fn(async () => ({
		ok: true,
		result: { callback_query_id: "q1" },
	})),
}));

vi.mock("@fastchat/shared/api", () => ({
	pressBotCallback: mocks.pressBotCallback,
}));

function flattenButtonStyle(
	container: unknown,
	testID: string,
): Record<string, unknown> {
	const style = findByTestId(container, testID).props.style;
	const pieces: unknown[] = Array.isArray(style) ? style : [style];
	const out: Record<string, unknown> = {};
	for (const piece of pieces) {
		if (piece !== null && typeof piece === "object") {
			Object.assign(out, piece as Record<string, unknown>);
		}
	}
	return out;
}

async function flush(): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.pressBotCallback.mockResolvedValue({
		ok: true,
		result: { callback_query_id: "q1" },
	});
});

describe("InlineKeyboard", () => {
	it("renders rows and presses a callback button", async () => {
		const rendered = await renderScreen(
			<InlineKeyboard
				token={TOKEN}
				chatId={CHAT_ID}
				messageId={MESSAGE_ID}
				markup={{
					inline_keyboard: [
						[
							{ text: "Yes", callback_data: "yes" },
							{ text: "No", callback_data: "no" },
						],
						[{ text: "Docs", url: DOCS_URL }],
					],
				}}
			/>,
		);
		try {
			expect(findAllByText(rendered.container, "Yes").length).toBeGreaterThan(
				0,
			);
			expect(findAllByText(rendered.container, "Docs").length).toBeGreaterThan(
				0,
			);

			await pressByTestId(rendered.container, "inline-keyboard-btn-0-1");
			await flush();
			expect(mocks.pressBotCallback).toHaveBeenCalledWith(
				"tok",
				"chat-1",
				"msg-1",
				"no",
			);
		} finally {
			await rendered.unmount();
		}
	});

	it("shows the send-failure text when the callback request fails", async () => {
		mocks.pressBotCallback.mockRejectedValueOnce(new Error("http 500"));
		const rendered = await renderScreen(
			<InlineKeyboard
				token={TOKEN}
				chatId={CHAT_ID}
				messageId={MESSAGE_ID}
				markup={{
					inline_keyboard: [[{ text: "Retry", callback_data: "again" }]],
				}}
			/>,
		);
		try {
			await pressByTestId(rendered.container, BUTTON_0_0);
			await flush();
			expect(
				findAllByText(rendered.container, "Failed to send message").length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("sizes buttons adaptively for touch and opens URL actions", async () => {
		const openSpy = vi.spyOn(Linking, "openURL").mockResolvedValue(undefined);
		const rendered = await renderScreen(
			<InlineKeyboard
				token={TOKEN}
				chatId={CHAT_ID}
				messageId={MESSAGE_ID}
				markup={{
					inline_keyboard: [
						[
							{ text: "No", callback_data: "no" },
							{ text: "Approve this long session", callback_data: "session" },
						],
						[{ text: "Docs", url: DOCS_URL }],
					],
				}}
			/>,
		);
		try {
			const flatNo = flattenButtonStyle(rendered.container, BUTTON_0_0);
			const flatLong = flattenButtonStyle(
				rendered.container,
				"inline-keyboard-btn-0-1",
			);
			expect(flatNo.minHeight).toBe(44);
			expect(flatNo.minWidth).toBe(92);
			expect(flatNo.flexGrow).toBe(1);
			expect(flatLong.flexGrow).toBe(3);

			await pressByTestId(rendered.container, "inline-keyboard-btn-1-0");
			expect(openSpy).toHaveBeenCalledWith(DOCS_URL);
		} finally {
			openSpy.mockRestore();
			await rendered.unmount();
		}
	});

	it("refuses non-http(s) URL schemes", async () => {
		const openSpy = vi.spyOn(Linking, "openURL").mockResolvedValue(undefined);
		const rendered = await renderScreen(
			<InlineKeyboard
				token={TOKEN}
				chatId={CHAT_ID}
				messageId={MESSAGE_ID}
				markup={{
					inline_keyboard: [[{ text: "Call", url: "tel:12345" }]],
				}}
			/>,
		);
		try {
			const button = findByTestId(rendered.container, BUTTON_0_0);
			expect(button.props.disabled).toBe(true);
			await pressByTestId(rendered.container, BUTTON_0_0).catch(
				() => undefined,
			);
			expect(openSpy).not.toHaveBeenCalled();
		} finally {
			openSpy.mockRestore();
			await rendered.unmount();
		}
	});

	it("renders nothing for an empty markup", async () => {
		const rendered = await renderScreen(
			<InlineKeyboard
				token={TOKEN}
				chatId={CHAT_ID}
				messageId={MESSAGE_ID}
				markup={{ inline_keyboard: [] }}
			/>,
		);
		try {
			expect(findAllByText(rendered.container, "…").length).toBe(0);
		} finally {
			await rendered.unmount();
		}
	});
});

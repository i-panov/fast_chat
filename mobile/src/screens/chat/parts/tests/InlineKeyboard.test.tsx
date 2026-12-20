import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	findAllByText,
	pressByTestId,
	renderScreen,
} from "../../../../test/renderScreen.tsx";
import { InlineKeyboard } from "../../InlineKeyboard.tsx";

const mocks = vi.hoisted(() => ({
	pressBotCallback: vi.fn(async () => ({
		ok: true,
		result: { callback_query_id: "q1" },
	})),
}));

vi.mock("@fastchat/shared/api", () => ({
	pressBotCallback: mocks.pressBotCallback,
}));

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
				token="tok"
				chatId="chat-1"
				messageId="msg-1"
				markup={{
					inline_keyboard: [
						[
							{ text: "Yes", callback_data: "yes" },
							{ text: "No", callback_data: "no" },
						],
						[{ text: "Docs", url: "https://example.com/docs" }],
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
				token="tok"
				chatId="chat-1"
				messageId="msg-1"
				markup={{
					inline_keyboard: [[{ text: "Retry", callback_data: "again" }]],
				}}
			/>,
		);
		try {
			await pressByTestId(rendered.container, "inline-keyboard-btn-0-0");
			await flush();
			expect(
				findAllByText(rendered.container, "Failed to send message").length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("renders nothing for an empty markup", async () => {
		const rendered = await renderScreen(
			<InlineKeyboard
				token="tok"
				chatId="chat-1"
				messageId="msg-1"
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

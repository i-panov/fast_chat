import type { Chat, Message } from "@fastchat/shared/types/api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	findAllByTestId,
	findAllByText,
	pressByTestId,
	renderScreen,
} from "../../../../test/renderScreen.tsx";
import { PinnedMessagesModal } from "../PinnedMessagesModal.tsx";

const mocks = vi.hoisted(() => ({
	loadPinnedMessages: vi.fn(),
}));

vi.mock("@fastchat/shared/chat/pins", () => ({
	loadPinnedMessages: mocks.loadPinnedMessages,
}));

const chat = {
	id: "chat-1",
	type: "group",
	name: "Team",
	members: [],
	pinnedMessageIds: ["m1"],
} as unknown as Chat;

const pinned = {
	id: "m1",
	chatId: "chat-1",
	fromId: "bob:test",
	fromNick: "bob",
	text: "pinned text",
	createdAt: "2026-12-20T12:00:00.000Z",
} as Message;

beforeEach(() => {
	vi.clearAllMocks();
	mocks.loadPinnedMessages.mockResolvedValue([pinned]);
});

describe("PinnedMessagesModal", () => {
	it("lists pinned messages and unpins them", async () => {
		const onUnpin = vi.fn();
		const rendered = await renderScreen(
			<PinnedMessagesModal
				visible
				onClose={vi.fn()}
				token="tok"
				chat={chat}
				onUnpin={onUnpin}
			/>,
		);
		try {
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(mocks.loadPinnedMessages).toHaveBeenCalledWith("tok", "chat-1");
			expect(
				findAllByText(rendered.container, "pinned text").length,
			).toBeGreaterThan(0);
			await pressByTestId(rendered.container, "pinned-unpin-m1");
			expect(onUnpin).toHaveBeenCalledWith("m1");
		} finally {
			await rendered.unmount();
		}
	});

	it("hides unpin when the user cannot pin in this chat", async () => {
		const rendered = await renderScreen(
			<PinnedMessagesModal
				visible
				onClose={vi.fn()}
				token="tok"
				chat={chat}
				canUnpin={false}
				onUnpin={vi.fn()}
			/>,
		);
		try {
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(
				findAllByTestId(rendered.container, "pinned-unpin-m1").length,
			).toBe(0);
		} finally {
			await rendered.unmount();
		}
	});
});

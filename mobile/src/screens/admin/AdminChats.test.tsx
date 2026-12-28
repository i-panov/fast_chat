import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	findAllByTestId,
	findAllByText,
	pressByTestId,
	renderScreen,
	textContent,
} from "../../test/renderScreen.tsx";
import { AdminChats } from "./AdminChats.tsx";

vi.mock("react-native", async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return { ...actual, FlatList: actual.TestFlatList };
});

const chats = [
	{
		id: "chat-1",
		type: "group",
		name: "First",
		ownerId: "alice:test",
		createdAt: "2026-12-28T10:00:00Z",
	},
	{
		id: "chat-2",
		type: "group",
		name: "Second",
		ownerId: "bob:test",
		createdAt: "2026-12-28T11:00:00Z",
	},
];

const CHATS_MORE = "admin-chats-more";
const NEWER_MESSAGE = "newer message";

function message(id: string, text: string, createdAt: string) {
	return {
		id,
		chatId: "chat-1",
		fromId: "alice:test",
		fromNick: "alice",
		text,
		createdAt,
		encrypted: false,
	};
}

const mocks = vi.hoisted(() => ({
	adminListChats: vi.fn(),
	adminListMessages: vi.fn(),
	adminDeleteChat: vi.fn(async () => ({ status: "ok" })),
	adminDeleteMessage: vi.fn(async () => ({ status: "ok" })),
}));

vi.mock("@fastchat/shared/api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@fastchat/shared/api")>();
	return {
		...actual,
		adminListChats: mocks.adminListChats,
		adminListMessages: mocks.adminListMessages,
		adminDeleteChat: mocks.adminDeleteChat,
		adminDeleteMessage: mocks.adminDeleteMessage,
	};
});

async function flush(milliseconds = 300): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, milliseconds));
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.adminListChats.mockImplementation(
		async (_token: string, _query: string, offset: number) => ({
			chats: offset === 0 ? chats.slice(0, 1) : chats.slice(1),
			total: chats.length,
			offset,
			limit: 50,
		}),
	);
	mocks.adminListMessages.mockImplementation(
		async (_token: string, _chatId: string, before?: string) =>
			before === undefined
				? {
						messages: [message("m2", NEWER_MESSAGE, "2026-12-28T12:00:00Z")],
						nextCursor: "cursor-1",
						hasMore: true,
					}
				: {
						messages: [message("m1", "older message", "2026-12-28T11:00:00Z")],
						nextCursor: undefined,
						hasMore: false,
					},
	);
});

describe("AdminChats pagination", () => {
	it("loads more chats and older messages", async () => {
		const rendered = await renderScreen(<AdminChats token="tok" />);
		try {
			await flush();
			expect(mocks.adminListChats).toHaveBeenCalledWith("tok", "", 0);
			expect(findAllByTestId(rendered.container, CHATS_MORE).length).toBe(1);

			await pressByTestId(rendered.container, CHATS_MORE);
			await flush(0);
			expect(mocks.adminListChats).toHaveBeenLastCalledWith("tok", "", 1);
			expect(
				findAllByText(rendered.container, "Second · group").length,
			).toBeGreaterThan(0);
			expect(findAllByTestId(rendered.container, CHATS_MORE).length).toBe(0);

			await pressByTestId(rendered.container, "admin-chat-chat-1");
			await flush(0);
			expect(mocks.adminListMessages).toHaveBeenCalledWith("tok", "chat-1");
			expect(textContent(rendered.container)).toContain(NEWER_MESSAGE);
			expect(
				findAllByTestId(rendered.container, "admin-messages-more").length,
			).toBe(1);

			await pressByTestId(rendered.container, "admin-messages-more");
			await flush(0);
			expect(mocks.adminListMessages).toHaveBeenLastCalledWith(
				"tok",
				"chat-1",
				"cursor-1",
			);
			const content = textContent(rendered.container);
			expect(content).toContain("older message");
			expect(content).toContain(NEWER_MESSAGE);
		} finally {
			await rendered.unmount();
		}
	});
});

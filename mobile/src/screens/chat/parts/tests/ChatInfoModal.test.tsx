import type { Chat, Message } from "@fastchat/shared/types/api";
import { Linking } from "react-native";
import { describe, expect, it, vi } from "vitest";
import {
	findAllByText,
	pressByTestId,
	renderScreen,
	textContent,
} from "../../../../test/renderScreen.tsx";
import { ChatInfoModal } from "../../../chatInfo/ChatInfoModal.tsx";

const CHAT = {
	id: "c1",
	type: "group",
	name: "Team",
	members: [
		{ id: "u1", nick: "Alice", displayName: "Alice A", username: "alice" },
		{
			id: "b1",
			nick: "helper_bot",
			displayName: "Helper",
			username: "helper_bot",
			isBot: true,
		},
	],
} as Chat;

const MESSAGES = [
	{
		id: "m1",
		chatId: "c1",
		fromId: "u1",
		fromNick: "Alice",
		text: "see https://example.com/one",
		createdAt: "2026-01-01T10:00:00Z",
		files: [
			{
				id: "f1",
				mimeType: "application/pdf",
				size: 2048,
				originalName: "notes.pdf",
				fileType: "file",
				url: "/f1",
			},
		],
		location: { lat: 10, lng: 20 },
	},
	{
		id: "m2",
		chatId: "c1",
		fromId: "u1",
		fromNick: "Alice",
		text: "",
		createdAt: "2026-01-02T10:00:00Z",
		files: [
			{
				id: "f2",
				mimeType: "video/mp4",
				size: 4096,
				originalName: "clip.mp4",
				fileType: "video",
				url: "/f2",
			},
			{
				id: "f3",
				mimeType: "audio/mpeg",
				size: 1024,
				originalName: "voice.mp3",
				fileType: "audio",
				url: "/f3",
			},
		],
	},
] as Message[];

function renderModal(messages: Message[] = MESSAGES) {
	return renderScreen(
		<ChatInfoModal
			visible
			onClose={vi.fn()}
			chat={CHAT}
			messages={messages}
			userId="u1"
		/>,
	);
}

describe("ChatInfoModal", () => {
	it("switches tabs and lists files, media, locations, links and members", async () => {
		const openSpy = vi.spyOn(Linking, "openURL").mockResolvedValue(undefined);
		const rendered = await renderModal();
		try {
			expect(textContent(rendered.container)).toContain("notes.pdf");

			await pressByTestId(rendered.container, "chat-info-tab-videos");
			expect(textContent(rendered.container)).toContain("clip.mp4");

			await pressByTestId(rendered.container, "chat-info-tab-audios");
			expect(textContent(rendered.container)).toContain("voice.mp3");

			await pressByTestId(rendered.container, "chat-info-tab-locations");
			expect(textContent(rendered.container)).toContain("10.00000, 20.00000");

			await pressByTestId(rendered.container, "chat-info-tab-links");
			expect(textContent(rendered.container)).toContain(
				"https://example.com/one",
			);

			await pressByTestId(rendered.container, "chat-info-tab-people");
			const content = textContent(rendered.container);
			expect(content).toContain("Alice A");
			expect(content).toContain("Helper");
			expect(content).toContain("BOT");
			expect(content).toContain("(you)");
		} finally {
			openSpy.mockRestore();
			await rendered.unmount();
		}
	});

	it("shows empty states", async () => {
		const rendered = await renderModal([]);
		try {
			expect(
				findAllByText(rendered.container, "Nothing here yet.").length,
			).toBeGreaterThan(0);
			await pressByTestId(rendered.container, "chat-info-tab-links");
			expect(
				findAllByText(rendered.container, "Nothing here yet.").length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});
});

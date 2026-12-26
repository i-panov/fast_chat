import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Chat, Message } from "../../types/api.ts";
import "../../i18n.ts";
import { ChatInfoModal } from "./ChatInfoModal.tsx";

const GROUP = {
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
	return render(
		<MantineProvider>
			<ChatInfoModal
				open
				onClose={vi.fn()}
				chat={GROUP}
				messages={messages}
				userId="u1"
			/>
		</MantineProvider>,
	);
}

const ALICE_LABEL_RE = /Alice A/;

// biome-ignore lint/security/noSecrets: test fixture strings are not secrets
describe("ChatInfoModal", () => {
	it("shows files, switches tabs and lists links and locations", () => {
		renderModal();

		expect(screen.getByText("Chat info")).toBeTruthy();
		expect(screen.getByText("notes.pdf")).toBeTruthy();

		fireEvent.click(screen.getByRole("tab", { name: "Video" }));
		expect(screen.getByText("clip.mp4")).toBeTruthy();

		fireEvent.click(screen.getByRole("tab", { name: "Audio" }));
		expect(screen.getByText("voice.mp3")).toBeTruthy();

		fireEvent.click(screen.getByRole("tab", { name: "Locations" }));
		expect(screen.getByText("10.00000, 20.00000")).toBeTruthy();

		fireEvent.click(screen.getByRole("tab", { name: "Links" }));
		const link = screen.getByRole("link", {
			name: "https://example.com/one",
		});
		expect(link.getAttribute("href")).toBe("https://example.com/one");

		fireEvent.click(screen.getByRole("tab", { name: "Members" }));
		expect(screen.getByText(ALICE_LABEL_RE)).toBeTruthy();
		expect(screen.getByText("Helper")).toBeTruthy();
	});

	it("shows empty states for a chat without matching content", () => {
		renderModal([]);

		expect(screen.getByText("Nothing here yet.")).toBeTruthy();
		fireEvent.click(screen.getByRole("tab", { name: "Links" }));
		expect(screen.getByText("Nothing here yet.")).toBeTruthy();
	});
});

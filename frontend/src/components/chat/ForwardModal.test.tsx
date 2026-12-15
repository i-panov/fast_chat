import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Chat, Message } from "../../types/api.ts";
import { ForwardModal } from "./ForwardModal.tsx";

const chat: Chat = {
	id: "c2",
	type: "group",
	name: "Target",
	ownerId: "alice:test",
	members: [{ id: "alice:test", nick: "alice" }],
	createdAt: "2026-01-01T00:00:00Z",
};
const privateChat: Chat = {
	id: "c3",
	type: "private",
	name: "",
	ownerId: "alice:test",
	members: [
		{ id: "alice:test", nick: "alice" },
		{ id: "bob:test", nick: "bob", username: "bob", displayName: "Bob B." },
	],
	createdAt: "2026-01-01T00:00:00Z",
};
const message: Message = {
	id: "m1",
	chatId: "c1",
	fromId: "bob:test",
	fromNick: "bob",
	text: "forwarded text",
	createdAt: "2026-01-01T00:00:00Z",
};

describe("ForwardModal", () => {
	it("forwards to the selected chat", () => {
		const onForward = vi.fn();
		render(
			<MantineProvider>
				<ForwardModal
					open
					onClose={() => {}}
					chats={[chat]}
					userId="alice:test"
					message={message}
					onForward={onForward}
				/>
			</MantineProvider>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Target" }));
		expect(onForward).toHaveBeenCalledWith("c2");
	});

	it("labels a channel with its own name", () => {
		const channel: Chat = {
			...chat,
			id: "channel-1",
			type: "channel",
			name: "News",
			members: [
				{ id: "alice:test", nick: "alice" },
				{ id: "bob:test", nick: "bob", username: "bob" },
			],
		};
		render(
			<MantineProvider>
				<ForwardModal
					open
					onClose={() => {}}
					chats={[channel]}
					userId="bob:test"
					message={message}
					onForward={() => {}}
				/>
			</MantineProvider>,
		);

		expect(screen.getByRole("button", { name: "News" })).toBeTruthy();
	});

	it("labels a direct chat with the display name, not the handle", () => {
		render(
			<MantineProvider>
				<ForwardModal
					open
					onClose={() => {}}
					chats={[privateChat]}
					userId="alice:test"
					message={message}
					onForward={() => {}}
				/>
			</MantineProvider>,
		);

		expect(screen.getByRole("button", { name: "Bob B." })).toBeTruthy();
		expect(screen.queryByText("@bob")).toBeNull();
	});
});

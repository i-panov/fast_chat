import type { Chat } from "@fastchat/shared/types/api";
import { AccessibilityInfo } from "react-native";
import { describe, expect, it, vi } from "vitest";
import {
	findByTestId,
	pressByTestId,
	renderScreen,
	textContent,
} from "../../test/renderScreen.tsx";
import { ChatListActionSheet } from "./ChatListActionSheet.tsx";

const PIN_ROW_ID = "chat-list-action-pin";

const chat = {
	id: "c1",
	type: "group",
	name: "Team",
	ownerId: "u1",
	members: [],
	createdAt: "2026-01-01T00:00:00Z",
} as unknown as Chat;

describe("ChatListActionSheet", () => {
	it("shows Pin/Unpin and closes through the sheet controls", async () => {
		const motionSpy = vi
			.spyOn(AccessibilityInfo, "isReduceMotionEnabled")
			.mockResolvedValue(true);
		const onPin = vi.fn();
		const onClose = vi.fn();
		const rendered = await renderScreen(
			<ChatListActionSheet
				chat={chat}
				userId="u1"
				pinned={false}
				onPin={onPin}
				onClose={onClose}
			/>,
		);
		try {
			const modal = findByTestId(
				rendered.container,
				"chat-list-action-sheet-modal",
			);
			expect(modal.props.animationType).toBe("none");
			const row = findByTestId(rendered.container, PIN_ROW_ID);
			expect(row.props.accessibilityLabel).toBe("Pin");
			await pressByTestId(rendered.container, PIN_ROW_ID);
			expect(onPin).toHaveBeenCalledTimes(1);
			await pressByTestId(rendered.container, "chat-list-action-close");
			expect(onClose).toHaveBeenCalledTimes(1);
		} finally {
			motionSpy.mockRestore();
			await rendered.unmount();
		}
	});

	it("shows Delete only when deletion is allowed", async () => {
		const onDelete = vi.fn();
		const rendered = await renderScreen(
			<ChatListActionSheet
				chat={chat}
				userId="u1"
				pinned={false}
				canDelete
				onPin={vi.fn()}
				onDelete={onDelete}
				onClose={vi.fn()}
			/>,
		);
		try {
			await pressByTestId(rendered.container, "chat-list-action-delete");
			expect(onDelete).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});

	it("shows Unpin for a pinned chat", async () => {
		const rendered = await renderScreen(
			<ChatListActionSheet
				chat={chat}
				userId="u1"
				pinned
				onPin={vi.fn()}
				onClose={vi.fn()}
			/>,
		);
		try {
			expect(
				textContent(findByTestId(rendered.container, PIN_ROW_ID)),
			).toContain("Unpin");
		} finally {
			await rendered.unmount();
		}
	});
});

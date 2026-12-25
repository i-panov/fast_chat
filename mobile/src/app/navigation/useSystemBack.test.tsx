import { act } from "react";
import { View } from "react-native";
import { describe, expect, it, vi } from "vitest";
import { renderScreen } from "../../test/renderScreen.tsx";
import { consumeSystemBack, useMobileBackStack } from "./useSystemBack.ts";

function BackHarness({
	stack,
}: {
	stack: Parameters<typeof useMobileBackStack<string | null, never>>[1];
}) {
	useMobileBackStack(true, stack);
	return <View />;
}

function makeStack(panel: string | null) {
	return {
		panel,
		addAccountOpen: false,
		inviteToken: null,
		searchOpen: false,
		newChatOpen: false,
		recoveryOpen: false,
		activeChat: null,
		setPanel: vi.fn(),
		setAddAccountOpen: vi.fn(),
		setInviteToken: vi.fn(),
		setSearchOpen: vi.fn(),
		setNewChatOpen: vi.fn(),
		setRecoveryOpen: vi.fn(),
		setActiveChat: vi.fn(),
	};
}

describe("useMobileBackStack", () => {
	it.each([
		["security", "profile"],
		["notifications", "profile"],
		["profile", null],
	])("returns from panel %s to %s", async (panel, expected) => {
		const stack = makeStack(panel);
		const rendered = await renderScreen(<BackHarness stack={stack} />);
		try {
			let consumed = false;
			await act(async () => {
				consumed = consumeSystemBack();
			});
			expect(consumed).toBe(true);
			expect(stack.setPanel).toHaveBeenCalledWith(expected);
		} finally {
			await rendered.unmount();
		}
	});
});

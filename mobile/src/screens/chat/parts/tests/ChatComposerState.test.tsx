import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	type ChatComposerState,
	useChatComposerState,
} from "../../../../app/hooks/useChatComposerState.ts";
import type { useMobileMessageActions } from "../../../../app/hooks/useMobileMessageActions.ts";
import type { MobilePlatform } from "../../../../platform/runtime.ts";
import { renderScreen } from "../../../../test/renderScreen.tsx";

vi.mock("../../../../app/hooks/media/useMobilePendingFiles.ts", () => ({
	useMobilePendingFiles: () => ({
		pendingFiles: [],
		pickFiles: vi.fn(),
		addLocalFiles: vi.fn(),
		removeFile: vi.fn(),
		clearPendingFiles: vi.fn(),
	}),
}));

let composer: ChatComposerState | null = null;

function Harness({ actions }: { actions: unknown }) {
	composer = useChatComposerState({
		platform: {} as MobilePlatform,
		actions: actions as ReturnType<typeof useMobileMessageActions>,
		chatId: "chat-1",
	});
	return null;
}

beforeEach(() => {
	vi.clearAllMocks();
	composer = null;
});

describe("useChatComposerState newlines", () => {
	it("keeps internal newlines when sending and normalizes CRLF", async () => {
		const actions = {
			send: vi.fn(async () => true),
			edit: vi.fn(async () => true),
		};
		const rendered = await renderScreen(<Harness actions={actions} />);
		try {
			act(() => {
				composer?.handleTextChange("first line\r\n\r\nsecond line");
			});
			await act(async () => {
				await composer?.send();
			});
			expect(actions.send).toHaveBeenCalledWith(
				"first line\n\nsecond line",
				undefined,
				undefined,
				[],
			);
		} finally {
			await rendered.unmount();
		}
	});

	it("keeps newlines in edited messages too", async () => {
		const actions = {
			send: vi.fn(async () => true),
			edit: vi.fn(async () => true),
		};
		const rendered = await renderScreen(<Harness actions={actions} />);
		try {
			const message = {
				id: "m1",
				chatId: "chat-1",
				fromId: "u1",
				fromNick: "alice",
				text: "old",
				createdAt: "2026-01-01T00:00:00Z",
				status: "sent",
			};
			act(() => {
				composer?.startEdit(message as never);
				composer?.handleTextChange("edited\rline");
			});
			await act(async () => {
				await composer?.send();
			});
			expect(actions.edit).toHaveBeenCalledWith(
				expect.objectContaining({ text: "edited\nline" }),
			);
		} finally {
			await rendered.unmount();
		}
	});
});

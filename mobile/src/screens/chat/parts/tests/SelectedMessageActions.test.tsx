import { blockUser } from "@fastchat/shared/api";
import type { Chat } from "@fastchat/shared/types/api";
import * as Clipboard from "expo-clipboard";
import { act } from "react";
import { Alert } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../../../app/hooks/useLiveData.ts";
import {
	findAllByText,
	renderScreen,
	textContent,
} from "../../../../test/renderScreen.tsx";
import { SelectedMessageActions } from "../../SelectedMessageActions.tsx";

vi.mock("@fastchat/shared/api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@fastchat/shared/api")>();
	return { ...actual, blockUser: vi.fn(async () => ({ users: [] })) };
});

const configMock = vi.hoisted(() => ({ fetchServerConfig: vi.fn() }));
vi.mock("@fastchat/shared/config/serverConfig", () => ({
	fetchServerConfig: configMock.fetchServerConfig,
}));

beforeEach(() => {
	configMock.fetchServerConfig.mockReset();
	configMock.fetchServerConfig.mockResolvedValue({
		messageEditTTL: 300,
		messageDeleteTTL: 300,
	});
});

const message = {
	id: "m1",
	chatId: "c1",
	fromId: "u2",
	fromNick: "bob",
	text: "hello",
	createdAt: "2026-01-01T00:00:00Z",
	status: "sent",
	encrypted: true,
} as unknown as ChatMessage;

function pressLabel(container: unknown, label: string) {
	const nodes = findAllByText(container, label);
	let current = nodes[0]?.parent ?? null;
	while (current !== null) {
		const onPress = current.props.onPress;
		if (typeof onPress === "function") {
			(onPress as () => void)();
			return;
		}
		current = current.parent;
	}
	throw new Error(`No pressable for ${label}`);
}

const ownMessage: ChatMessage = {
	...message,
	fromId: "u1",
	fromNick: "alice",
};

function renderActions(
	msg: ChatMessage,
	handlers: {
		onClose?: () => void;
		onStartSelection?: (id: string) => void;
		setError?: (message: string) => void;
		chat?: Chat;
		canPin?: boolean;
	},
) {
	return renderScreen(
		<SelectedMessageActions
			message={msg}
			chat={handlers.chat}
			canPin={handlers.canPin}
			userId="u1"
			token="tok"
			composer={{ setError: handlers.setError ?? vi.fn() } as never}
			actions={
				{
					remove: vi.fn(async () => undefined),
					togglePin: vi.fn(async () => null),
					toggleReaction: vi.fn(async () => undefined),
					retry: vi.fn(async () => undefined),
					cancel: vi.fn(async () => undefined),
				} as never
			}
			onStartSelection={handlers.onStartSelection}
			onClose={handlers.onClose ?? vi.fn()}
		/>,
	);
}

async function flushConfig(): Promise<void> {
	await act(async () => {
		await Promise.resolve();
	});
}

describe("SelectedMessageActions parity actions", () => {
	it("hides edit/delete for forbidden TTLs and shows them for unlimited", async () => {
		const recent = { ...ownMessage, createdAt: new Date().toISOString() };

		configMock.fetchServerConfig.mockResolvedValue({
			messageEditTTL: -1,
			messageDeleteTTL: -1,
		});
		const forbidden = await renderActions(recent, {});
		try {
			await flushConfig();
			const content = textContent(forbidden.container);
			expect(content).not.toContain("Edit");
			expect(content).not.toContain("Delete");
		} finally {
			await forbidden.unmount();
		}

		configMock.fetchServerConfig.mockResolvedValue({
			messageEditTTL: 0,
			messageDeleteTTL: 0,
		});
		const unlimited = await renderActions(recent, {});
		try {
			await flushConfig();
			const content = textContent(unlimited.container);
			expect(content).toContain("Edit");
			expect(content).toContain("Delete");
		} finally {
			await unlimited.unmount();
		}
	});

	it("copies text and blocks the sender on someone else's message", async () => {
		const copySpy = vi.spyOn(Clipboard, "setStringAsync");
		const alertSpy = vi
			.spyOn(Alert, "alert")
			.mockImplementation((_title, _message, buttons) => {
				const confirm = buttons?.find((button) => button.text === "Block user");
				confirm?.onPress?.();
			});
		const rendered = await renderActions(message, {});
		try {
			pressLabel(rendered.container, "Copy");
			expect(copySpy).toHaveBeenCalledWith("hello");
			pressLabel(rendered.container, "Block user");
			await Promise.resolve();
			await Promise.resolve();
			expect(alertSpy).toHaveBeenCalled();
			expect(blockUser).toHaveBeenCalledWith("tok", "u2");
		} finally {
			alertSpy.mockRestore();
			copySpy.mockRestore();
			await rendered.unmount();
		}
	});

	it("starts multiselection from an own message", async () => {
		const onStartSelection = vi.fn();
		const rendered = await renderActions(ownMessage, { onStartSelection });
		try {
			pressLabel(rendered.container, "Select");
			expect(onStartSelection).toHaveBeenCalledWith("m1");
		} finally {
			await rendered.unmount();
		}
	});

	it("hides pin and unpin actions when the chat role cannot pin", async () => {
		const memberChat = {
			id: "c1",
			type: "channel",
			name: "News",
			ownerId: "owner:test",
			myRole: "subscriber",
			members: [],
			createdAt: "2026-01-01T00:00:00Z",
		} as Chat;
		const hidden = await renderActions(message, {
			chat: memberChat,
			canPin: false,
		});
		try {
			const content = textContent(hidden.container);
			expect(content).not.toContain("Pin");
			expect(content).not.toContain("Unpin");
		} finally {
			await hidden.unmount();
		}
		const visible = await renderActions(message, {
			chat: memberChat,
			canPin: true,
		});
		try {
			expect(textContent(visible.container)).toContain("Pin");
		} finally {
			await visible.unmount();
		}
	});
});

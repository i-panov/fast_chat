import type { Chat } from "@fastchat/shared/types/api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MobilePlatform } from "../../../../platform/runtime.ts";
import { openStoredChat } from "./useMobileNavigation.ts";

const syncMocks = vi.hoisted(() => ({
	scheduleSync: vi.fn(),
}));

vi.mock("@fastchat/shared/sync/syncEngine", () => ({
	scheduleSync: syncMocks.scheduleSync,
}));

function fakePlatform(initialChat: Chat | undefined) {
	let stored = initialChat;
	let listener: (() => void) | null = null;
	const platform = {
		storage: {
			chats: {
				getById: vi.fn(async () => stored),
			},
		},
		subscribeChanges: vi.fn((next: () => void) => {
			listener = next;
			return () => {
				if (listener === next) listener = null;
			};
		}),
	};
	return {
		platform: platform as unknown as MobilePlatform,
		subscribeChanges: platform.subscribeChanges,
		setStored(chat: Chat | undefined) {
			stored = chat;
		},
		notify() {
			listener?.();
		},
	};
}

const chat = {
	id: "chat-1",
	type: "private",
	members: [],
} as unknown as Chat;

beforeEach(() => {
	vi.clearAllMocks();
});

describe("openStoredChat", () => {
	it("opens a chat immediately when it is already stored", async () => {
		const fake = fakePlatform(chat);
		const open = vi.fn();
		openStoredChat(fake.platform, "chat-1", open);
		await Promise.resolve();
		await Promise.resolve();
		expect(open).toHaveBeenCalledTimes(1);
		expect(open.mock.calls[0]?.[0]).toMatchObject({ id: "chat-1" });
		expect(syncMocks.scheduleSync).not.toHaveBeenCalled();
	});

	it("waits for sync and opens once the chat appears", async () => {
		const fake = fakePlatform(undefined);
		const open = vi.fn();
		openStoredChat(fake.platform, "chat-1", open);
		await Promise.resolve();
		await Promise.resolve();
		expect(open).not.toHaveBeenCalled();
		expect(syncMocks.scheduleSync).toHaveBeenCalledTimes(1);
		expect(fake.subscribeChanges).toHaveBeenCalledTimes(1);

		fake.setStored(chat);
		fake.notify();
		await Promise.resolve();
		await Promise.resolve();
		expect(open).toHaveBeenCalledTimes(1);
	});

	it("stops waiting when cancelled", async () => {
		const fake = fakePlatform(undefined);
		const open = vi.fn();
		const cancel = openStoredChat(fake.platform, "chat-1", open);
		await Promise.resolve();
		await Promise.resolve();
		cancel();
		fake.setStored(chat);
		fake.notify();
		await Promise.resolve();
		await Promise.resolve();
		expect(open).not.toHaveBeenCalled();
	});
});

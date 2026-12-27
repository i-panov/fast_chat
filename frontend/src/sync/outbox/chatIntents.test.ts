import { beforeEach, describe, expect, it, vi } from "vitest";
import { chatsRepo } from "../../db/chatsRepo.ts";
import { setActiveAccountKey } from "../../db/init.ts";
import { pendingBlobsRepo } from "../../db/pendingBlobsRepo.ts";
import {
	dropIntentsForChat,
	listChatIntents,
	queueChatIntent,
	replayPendingChatIntents,
} from "./chatIntents.ts";

vi.mock("@fastchat/shared/api", () => ({
	createChat: vi.fn(),
	uploadChatAvatar: vi.fn(),
	uploadFile: vi.fn(),
}));

import { createChat, uploadChatAvatar, uploadFile } from "@fastchat/shared/api";
import type { Mock } from "vitest";

const createChatMock = createChat as Mock;
const uploadFileMock = uploadFile as Mock;
const uploadChatAvatarMock = uploadChatAvatar as Mock;

function seedGroupChat() {
	return chatsRepo.upsert({
		id: "chat-1",
		type: "group",
		name: "g",
		ownerId: "alice:test",
		members: [{ id: "alice:test", nick: "alice" }],
		createdAt: "2026-08-30T09:00:00.000Z",
	});
}

beforeEach(() => {
	setActiveAccountKey("alice:test");
	vi.clearAllMocks();
	createChatMock.mockResolvedValue({
		chat: {
			id: "chat-new",
			type: "group",
			name: "fresh",
			ownerId: "alice:test",
			members: [{ id: "alice:test", nick: "alice" }],
			createdAt: "2026-08-30T09:00:00.000Z",
		},
	});
	uploadFileMock.mockResolvedValue({
		file: { id: "file-1", name: "a.png" },
	});
	uploadChatAvatarMock.mockResolvedValue({
		chat: {
			id: "chat-1",
			type: "group",
			name: "g",
			ownerId: "alice:test",
			members: [{ id: "alice:test", nick: "alice" }],
			avatarUrl: "blob:avatar",
			createdAt: "2026-08-30T09:00:00.000Z",
		},
	});
});

describe("honest-UX chat intents", () => {
	it("replays a queued group create on the next online tick", async () => {
		await queueChatIntent({
			kind: "createGroup",
			name: "fresh",
			memberIds: ["bob:test"],
			createdAt: "2026-08-30T09:00:00.000Z",
		});

		await replayPendingChatIntents("tok", "alice:test");

		expect(createChatMock).toHaveBeenCalledTimes(1);
		const [calledToken, calledOptions] = createChatMock.mock.calls[0] as [
			string,
			{
				type: string;
				name: string;
				memberIds: string[];
				intentId?: string;
			},
		];
		expect(calledToken).toBe("tok");
		expect(calledOptions).toMatchObject({
			type: "group",
			name: "fresh",
			memberIds: ["bob:test"],
		});
		expect(typeof calledOptions.intentId).toBe("string");
		expect(await listChatIntents()).toEqual([]);
		expect((await chatsRepo.getById("chat-new"))?.name).toBe("fresh");
	});

	it("replays a staged avatar behind a fresh upload", async () => {
		await seedGroupChat();
		const blob = new Blob(["avatar-bytes"], { type: "image/png" });
		await pendingBlobsRepo.put({
			id: "blob-1",
			blob,
			name: "a.png",
			mimeType: "image/png",
			size: blob.size,
		});
		await queueChatIntent({
			kind: "avatar",
			chatId: "chat-1",
			blobId: "blob-1",
			fileName: "a.png",
			mimeType: "image/png",
			createdAt: "2026-08-30T09:00:00.000Z",
		});

		await replayPendingChatIntents("tok", "alice:test");

		expect(uploadFileMock).toHaveBeenCalledOnce();
		expect(uploadChatAvatarMock).toHaveBeenCalledWith(
			"tok",
			"chat-1",
			"file-1",
		);
		expect(await listChatIntents()).toEqual([]);
		expect(await pendingBlobsRepo.get("blob-1")).toBeUndefined();
		expect((await chatsRepo.getById("chat-1"))?.avatarUrl).toBe("blob:avatar");
	});

	it("drops a terminally refused intent instead of retrying forever", async () => {
		createChatMock.mockRejectedValue(new Error("http 400: bad name"));
		await queueChatIntent({
			kind: "createGroup",
			name: "",
			memberIds: [],
			createdAt: "2026-08-30T09:00:00.000Z",
		});

		await replayPendingChatIntents("tok", "alice:test");

		expect(createChatMock).toHaveBeenCalledOnce();
		expect(await listChatIntents()).toEqual([]);
	});

	it("keeps the intent queued when the network is transiently down", async () => {
		createChatMock.mockRejectedValue(new Error("http 500: boom"));
		await queueChatIntent({
			kind: "createGroup",
			name: "fresh",
			memberIds: [],
			createdAt: "2026-08-30T09:00:00.000Z",
		});

		await expect(replayPendingChatIntents("tok", "alice:test")).rejects.toThrow(
			"http 500",
		);
		expect(await listChatIntents()).toHaveLength(1);
	});

	it("a chat delete drops its pending avatar intent", async () => {
		await pendingBlobsRepo.put({
			id: "blob-1",
			blob: new Blob(["x"]),
			name: "a.png",
			mimeType: "image/png",
			size: 1,
		});
		await queueChatIntent({
			kind: "avatar",
			chatId: "chat-1",
			blobId: "blob-1",
			fileName: "a.png",
			mimeType: "image/png",
			createdAt: "2026-08-30T09:00:00.000Z",
		});

		await dropIntentsForChat("chat-1");

		expect(await listChatIntents()).toEqual([]);
		expect(await pendingBlobsRepo.get("blob-1")).toBeUndefined();
	});
});

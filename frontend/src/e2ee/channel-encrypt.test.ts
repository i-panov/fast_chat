import { beforeEach, describe, expect, it, vi } from "vitest";
import { chatsRepo } from "../db/chatsRepo.ts";
import { setActiveAccountKey } from "../db/init.ts";
import type { ChannelKeyInfo, Message } from "../types/api.ts";
import { encryptedPayloadJSON, encryptForChat } from "./chat-encrypt.ts";
import { generateKeyPair, type KeyPair } from "./crypto.ts";
import { confirmNewKey, ensureAccountKeys } from "./keys.ts";
import { decryptMessage } from "./message.ts";

const keyStore = vi.hoisted(() => ({
	alice: null as KeyPair | null,
	bob: null as KeyPair | null,
	carol: null as KeyPair | null,
}));

const channelState = vi.hoisted(() => ({
	keys: new Map<string, ChannelKeyInfo[]>(),
	putCalls: [] as Array<{ chatId: string; version: number }>,
	currentUser: "alice:test",
}));

vi.mock("../../../packages/shared/src/api/index.ts", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("../../../packages/shared/src/api/index.ts")
		>();
	return {
		...actual,
		fileExistsByHash: vi.fn(() => Promise.resolve(false)),
		getChatInfo: vi.fn(() => Promise.reject(new Error("offline"))),
		getPublicKey: vi.fn((_token: string, userId: string) => {
			const key =
				userId === "alice:test"
					? keyStore.alice
					: userId === "bob:test"
						? keyStore.bob
						: userId === "carol:test"
							? keyStore.carol
							: null;
			return Promise.resolve(
				key === null
					? {
							publicKey: "",
							identityPublicKey: "",
							keyVersion: "",
							masterKeyVersion: 1,
						}
					: {
							publicKey: key.publicKey,
							identityPublicKey: "",
							keyVersion: "v",
							masterKeyVersion: 1,
						},
			);
		}),
		uploadPublicKey: vi.fn(),
		getKeyBackup: vi.fn(() => {
			throw new Error("http 404: no key backup");
		}),
		getSessions: vi.fn(() =>
			Promise.resolve({
				currentSessionId: "s1",
				sessions: [{ id: "s1", current: true }],
			}),
		),
		setKeyBackup: vi.fn(),
		deleteKeyBackup: vi.fn(),
		getChannelKeys: vi.fn((_token: string, chatId: string) => ({
			keys: (channelState.keys.get(chatId) ?? []).map((key) => ({
				...key,
				envelopes: key.envelopes?.map((envelope) => ({ ...envelope })),
			})),
		})),
		putChannelKey: vi.fn(
			(
				_token: string,
				chatId: string,
				params: Omit<ChannelKeyInfo, "chatId" | "createdBy" | "createdAt">,
			) => {
				const list = channelState.keys.get(chatId) ?? [];
				channelState.keys.set(chatId, [
					...list,
					{
						chatId,
						...params,
						createdBy: channelState.currentUser,
						createdAt: new Date().toISOString(),
					},
				]);
				channelState.putCalls.push({ chatId, version: params.version });
				return { status: "ok" };
			},
		),
	};
});

function channelMessage(id: string, text: string, payload: string): Message {
	return {
		id,
		chatId: "chan-e2ee",
		fromId: "alice:test",
		fromNick: "alice",
		text,
		encrypted: true,
		encryptedPayload: payload,
		createdAt: "2026-01-01T00:00:00Z",
	};
}

async function seedChannel(members: Array<{ id: string; role: string }>) {
	await chatsRepo.upsert({
		id: "chan-e2ee",
		type: "channel",
		name: "Private channel",
		ownerId: "alice:test",
		encryptionMode: "e2ee",
		members: members.map((member) => ({
			id: member.id,
			nick: member.id.split(":")[0],
			role: member.role as "owner" | "admin" | "subscriber",
		})),
		createdAt: "2026-01-01T00:00:00Z",
	});
}

beforeEach(async () => {
	setActiveAccountKey("alice:test");
	confirmNewKey();
	keyStore.alice = await ensureAccountKeys("token");
	keyStore.bob = await generateKeyPair();
	keyStore.carol = await generateKeyPair();
	channelState.keys.clear();
	channelState.putCalls.length = 0;
	channelState.currentUser = "alice:test";
	await seedChannel([
		{ id: "alice:test", role: "owner" },
		{ id: "bob:test", role: "admin" },
		{ id: "carol:test", role: "subscriber" },
	]);
});

describe("channel v4 encryption", () => {
	it("publishes a channel key and hides the author from subscribers", async () => {
		const encrypted = await encryptForChat(
			"token",
			"chan-e2ee",
			{ text: "anonymous post" },
			{},
			undefined,
			{ messageId: "m-chan-1", fromId: "alice:test" },
		);
		if (encrypted === null) throw new Error("encryptForChat returned null");
		expect(encrypted.version).toBe(4);
		expect(encrypted.senderKey).toBeUndefined();
		expect(encrypted.identityKey).toBeUndefined();

		const payload = encryptedPayloadJSON(encrypted);
		const parsed = JSON.parse(payload) as Record<string, unknown>;
		expect(parsed.v).toBe(4);
		expect(parsed.senderKey).toBeUndefined();
		expect(parsed.identityKey).toBeUndefined();
		expect(parsed.channelKeyVersion).toBe(1);
		const authorEnvelopes = parsed.authorEnvelopes as Array<{ keyId: string }>;
		expect(authorEnvelopes.map((item) => item.keyId).sort()).toEqual([
			"alice:test",
			"bob:test",
		]);
		const envelopes = parsed.envelopes as Array<{ keyId: string }>;
		expect(envelopes.map((item) => item.keyId).sort()).toEqual([
			"alice:test",
			"bob:test",
			"carol:test",
		]);

		const asSubscriber = await decryptMessage(
			channelMessage("m-chan-1", encrypted.ciphertext, payload),
			"carol:test",
			keyStore.carol,
		);
		expect(asSubscriber.text).toBe("anonymous post");
		expect(asSubscriber.channelAuthorId).toBeUndefined();

		const asAdmin = await decryptMessage(
			channelMessage("m-chan-1", encrypted.ciphertext, payload),
			"bob:test",
			keyStore.bob,
		);
		expect(asAdmin.text).toBe("anonymous post");
		expect(asAdmin.channelAuthorId).toBe("alice:test");
	});

	it("rejects a channel post whose channel signature was tampered with", async () => {
		const encrypted = await encryptForChat(
			"token",
			"chan-e2ee",
			{ text: "signed post" },
			{},
			undefined,
			{ messageId: "m-chan-2", fromId: "alice:test" },
		);
		if (encrypted === null) throw new Error("encryptForChat returned null");
		const parsed = JSON.parse(encryptedPayloadJSON(encrypted)) as {
			signature: string;
		};
		parsed.signature =
			(parsed.signature.startsWith("A") ? "B" : "A") +
			parsed.signature.slice(1);
		const out = await decryptMessage(
			channelMessage("m-chan-2", encrypted.ciphertext, JSON.stringify(parsed)),
			"carol:test",
			keyStore.carol,
		);
		expect(out.undecryptable).toBe(true);
	});

	it("rotates the channel key when the admin roster changes", async () => {
		await seedChannel([
			{ id: "alice:test", role: "owner" },
			{ id: "bob:test", role: "subscriber" },
			{ id: "carol:test", role: "subscriber" },
		]);
		const first = await encryptForChat(
			"token",
			"chan-e2ee",
			{ text: "before promotion" },
			{},
			undefined,
			{ messageId: "m-chan-3", fromId: "alice:test" },
		);
		expect(first).not.toBeNull();
		expect(channelState.putCalls).toEqual([
			{ chatId: "chan-e2ee", version: 1 },
		]);

		await seedChannel([
			{ id: "alice:test", role: "owner" },
			{ id: "bob:test", role: "admin" },
			{ id: "carol:test", role: "subscriber" },
		]);
		const second = await encryptForChat(
			"token",
			"chan-e2ee",
			{ text: "after promotion" },
			{},
			undefined,
			{ messageId: "m-chan-4", fromId: "alice:test" },
		);
		expect(second).not.toBeNull();
		expect(channelState.putCalls).toEqual([
			{ chatId: "chan-e2ee", version: 1 },
			{ chatId: "chan-e2ee", version: 2 },
		]);
		const latest = channelState.keys.get("chan-e2ee")?.at(-1);
		expect(latest?.envelopes?.map((item) => item.keyId).sort()).toEqual([
			"alice:test",
			"bob:test",
		]);
	});
});

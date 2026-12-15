import { describe, expect, it } from "vitest";
import { generateIdentityKeyPair } from "../e2ee/crypto.ts";
import type { Message } from "../types/api.ts";
import { collectIdentityChangeEvents } from "./identityTimeline.ts";

function msg(
	id: string,
	fromId: string,
	identityKey: string | undefined,
	createdAt = "2026-01-01T00:00:00Z",
): Message {
	return {
		id,
		chatId: "chat-1",
		fromId,
		fromNick: fromId.split(":")[0] ?? fromId,
		text: id,
		createdAt,
		senderIdentityKey: identityKey,
	};
}

describe("collectIdentityChangeEvents", () => {
	it("places one event before the first message under a new key", async () => {
		const first = (await generateIdentityKeyPair()).publicKey;
		const second = (await generateIdentityKeyPair()).publicKey;
		const messages = [
			msg("m1", "bob:test", first, "2026-01-01T00:00:00Z"),
			msg("m2", "bob:test", second, "2026-01-01T00:01:00Z"),
			msg("m3", "bob:test", second, "2026-01-01T00:02:00Z"),
		];

		const events = collectIdentityChangeEvents(messages);

		expect([...events.keys()]).toEqual(["m2"]);
		expect(events.get("m2")).toMatchObject({
			fromId: "bob:test",
			nick: "bob",
			createdAt: "2026-01-01T00:01:00Z",
			identityKey: second,
			previousIdentityKey: first,
		});
	});

	it("treats equivalent base64 encodings as the same key", async () => {
		const key = (await generateIdentityKeyPair()).publicKey;
		const padded = `${key}${"=".repeat((4 - (key.length % 4)) % 4)}`;
		const messages = [
			msg("m1", "bob:test", key),
			msg("m2", "bob:test", padded),
		];
		expect(collectIdentityChangeEvents(messages).size).toBe(0);
	});

	it("tracks senders independently in a group chat", async () => {
		const aliceFirst = (await generateIdentityKeyPair()).publicKey;
		const aliceSecond = (await generateIdentityKeyPair()).publicKey;
		const bob = (await generateIdentityKeyPair()).publicKey;
		const messages = [
			msg("a1", "alice:test", aliceFirst),
			msg("b1", "bob:test", bob),
			msg("a2", "alice:test", aliceSecond),
		];

		const events = collectIdentityChangeEvents(messages);

		expect([...events.keys()]).toEqual(["a2"]);
		expect(events.get("a2")?.fromId).toBe("alice:test");
	});

	it("skips anonymous channel admin posts because their fromId is shared", async () => {
		const first = (await generateIdentityKeyPair()).publicKey;
		const second = (await generateIdentityKeyPair()).publicKey;
		const events = collectIdentityChangeEvents([
			{
				...msg("m1", "owner:test", first),
				channelAuthorId: "admin-a:test",
			},
			{
				...msg("m2", "owner:test", second),
				channelAuthorId: "admin-b:test",
			},
		]);
		expect(events.size).toBe(0);
	});

	it("ignores messages without a verified sender identity", () => {
		const events = collectIdentityChangeEvents([
			msg("m1", "bob:test", undefined),
			msg("m2", "bob:test", ""),
		]);
		expect(events.size).toBe(0);
	});
});

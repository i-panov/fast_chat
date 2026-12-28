import { describe, expect, it } from "vitest";
import type { Chat } from "../types/api.ts";
import { canDeleteChat, canPinChat } from "./permissions.ts";

function chat(overrides: Partial<Chat>): Chat {
	return {
		id: "c1",
		type: "private",
		name: "",
		ownerId: "alice:test",
		myRole: "member",
		members: [],
		createdAt: "2026-01-01T00:00:00Z",
		...overrides,
	};
}

describe("chat permissions", () => {
	it("allows pinning private chats and groups only for the owner", () => {
		expect(canPinChat(chat({ type: "private" }), "alice:test")).toBe(true);
		expect(canPinChat(chat({ type: "group" }), "alice:test")).toBe(true);
		expect(canPinChat(chat({ type: "group" }), "bob:test")).toBe(false);
	});

	it("allows channel pinning only for owner or admin", () => {
		expect(
			canPinChat(
				chat({ type: "channel", myRole: "admin", ownerId: "bob:test" }),
				"alice:test",
			),
		).toBe(true);
		expect(
			canPinChat(
				chat({ type: "channel", myRole: "owner", ownerId: "alice:test" }),
				"alice:test",
			),
		).toBe(true);
		expect(
			canPinChat(
				chat({ type: "channel", myRole: "subscriber", ownerId: "bob:test" }),
				"alice:test",
			),
		).toBe(false);
	});

	it("allows deleting private chats and owned broadcast chats", () => {
		expect(canDeleteChat(chat({ type: "self" }), "alice:test")).toBe(false);
		expect(canDeleteChat(chat({ type: "private" }), "bob:test")).toBe(true);
		expect(canDeleteChat(chat({ type: "group" }), "alice:test")).toBe(true);
		expect(canDeleteChat(chat({ type: "group" }), "bob:test")).toBe(false);
		expect(canDeleteChat(chat({ type: "channel" }), "alice:test")).toBe(true);
		expect(canDeleteChat(chat({ type: "channel" }), "bob:test")).toBe(false);
	});
});

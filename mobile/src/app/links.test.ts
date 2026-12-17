import { describe, expect, it } from "vitest";
import { chatIdFromUrl, inviteTokenFromUrl } from "./links.ts";

describe("invite link parsing", () => {
	it("extracts a token from web and custom-scheme links", () => {
		expect(inviteTokenFromUrl("https://chat.example/join/abc123")).toBe(
			"abc123",
		);
		expect(inviteTokenFromUrl("fastchat://join/invite_token-1")).toBe(
			"invite_token-1",
		);
	});

	it("ignores unrelated links and rejects empty tokens", () => {
		expect(inviteTokenFromUrl("https://chat.example/chat/1")).toBeNull();
		expect(inviteTokenFromUrl("fastchat://join/")).toBeNull();
	});

	it("extracts chat ids from push deep links", () => {
		expect(chatIdFromUrl("fastchat://chat/chat-123")).toBe("chat-123");
		expect(chatIdFromUrl("https://chat.example/chat/abc-token_1")).toBe(
			"abc-token_1",
		);
		expect(chatIdFromUrl("fastchat://join/abc123")).toBeNull();
		expect(chatIdFromUrl("fastchat://chat/")).toBeNull();
	});
});

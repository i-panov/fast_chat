import { describe, expect, it } from "vitest";
import {
	callActionFromUrl,
	chatIdFromUrl,
	inviteTokenFromUrl,
} from "./links.ts";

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

describe("call notification links", () => {
	it("parses accept and decline actions with the chat id and nonce", () => {
		expect(
			callActionFromUrl(
				"fastchat://call/call-1?action=accept&chatId=chat-9&nonce=n1",
			),
		).toEqual({
			callId: "call-1",
			action: "accept",
			chatId: "chat-9",
			nonce: "n1",
		});
		expect(
			callActionFromUrl("fastchat://call/call-2?action=decline&chatId=chat-8"),
		).toEqual({
			callId: "call-2",
			action: "decline",
			chatId: "chat-8",
			nonce: null,
		});
	});

	it("parses the group call join action", () => {
		expect(
			callActionFromUrl("fastchat://call/call-4?action=join&chatId=chat-7"),
		).toEqual({
			callId: "call-4",
			action: "join",
			chatId: "chat-7",
			nonce: null,
		});
	});

	it("drops malformed chat ids and defaults to open", () => {
		expect(callActionFromUrl("fastchat://call/call-3")).toEqual({
			callId: "call-3",
			action: "open",
			chatId: null,
			nonce: null,
		});
		expect(
			callActionFromUrl("fastchat://call/call-5?action=accept&chatId=../x"),
		).toEqual({
			callId: "call-5",
			action: "accept",
			chatId: null,
			nonce: null,
		});
		expect(callActionFromUrl("fastchat://chat/chat-1")).toBeNull();
		expect(callActionFromUrl("fastchat://call/")).toBeNull();
	});
});

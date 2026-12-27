import { describe, expect, it } from "vitest";
import { notificationTapTarget } from "./notificationTarget.ts";

describe("notification tap targets", () => {
	it("routes chat payloads to a chat (and thread when present)", () => {
		expect(notificationTapTarget({ chatId: "c1" })).toEqual({
			kind: "chat",
			chatId: "c1",
		});
		expect(notificationTapTarget({ chatId: "c1", threadId: "t1" })).toEqual({
			kind: "chat",
			chatId: "c1",
			threadId: "t1",
		});
	});

	it("routes native UnifiedPush chat urls", () => {
		expect(notificationTapTarget({ url: "fastchat://chat/chat-42" })).toEqual({
			kind: "chat",
			chatId: "chat-42",
		});
	});

	it("routes invite urls and ignores empty payloads", () => {
		expect(notificationTapTarget({ url: "fastchat://join/invite-1" })).toEqual({
			kind: "invite",
			token: "invite-1",
		});
		expect(notificationTapTarget(undefined)).toEqual({ kind: "none" });
		expect(notificationTapTarget({})).toEqual({ kind: "none" });
		expect(notificationTapTarget({ chatId: "  " })).toEqual({ kind: "none" });
	});

	it("rejects malformed push chat ids", () => {
		expect(notificationTapTarget({ chatId: "../evil" })).toEqual({
			kind: "none",
		});
		expect(
			notificationTapTarget({ chatId: "c1", threadId: "bad/thread" }),
		).toEqual({ kind: "chat", chatId: "c1" });
	});
});

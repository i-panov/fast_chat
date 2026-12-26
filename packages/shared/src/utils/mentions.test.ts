import { describe, expect, it } from "vitest";
import { highlightMentions, parseMentions } from "./mentions.ts";

const MEMBERS = [
	{ id: "u1", username: "alice", nick: "Alice" },
	{ id: "u2", username: "bob", nick: "Bob" },
];

describe("mentions", () => {
	it("resolves handles to member ids and detects self-mentions", () => {
		const parsed = parseMentions("hi @alice and @bob!", MEMBERS, "u2");
		expect(parsed.mentionIds).toEqual(["u1", "u2"]);
		expect(parsed.selfMentioned).toBe(true);
		expect(parsed.segments).toEqual([
			{ text: "hi ", mentioned: false },
			{ text: "@alice", mentioned: true, userId: "u1" },
			{ text: " and ", mentioned: false },
			{ text: "@bob", mentioned: true, userId: "u2" },
			{ text: "!", mentioned: false },
		]);
	});

	it("ignores unknown handles and keeps plain text intact", () => {
		const parsed = parseMentions("email a@test.com", MEMBERS, "u1");
		expect(parsed.mentionIds).toEqual([]);
		expect(parsed.selfMentioned).toBe(false);
		expect(parsed.segments).toEqual([
			{ text: "email a@test.com", mentioned: false },
		]);
	});

	it("highlights any handle token for rendering", () => {
		expect(highlightMentions("ping @carol now")[1]).toEqual({
			text: "@carol",
			mentioned: true,
		});
	});
});

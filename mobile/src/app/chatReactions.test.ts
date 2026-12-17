import { describe, expect, it } from "vitest";
import { optimisticReactions } from "./chatReactions.ts";

describe("optimisticReactions", () => {
	it("adds a new reaction and increments an existing one", () => {
		expect(optimisticReactions([], "👍", false)).toEqual([
			{ emoji: "👍", count: 1, me: true },
		]);
		expect(
			optimisticReactions([{ emoji: "👍", count: 2, me: false }], "👍", false),
		).toEqual([{ emoji: "👍", count: 3, me: true }]);
	});

	it("removes my reaction and drops an empty aggregate", () => {
		expect(
			optimisticReactions([{ emoji: "❤️", count: 1, me: true }], "❤️", true),
		).toEqual([]);
		expect(
			optimisticReactions(
				[
					{ emoji: "❤️", count: 2, me: true },
					{ emoji: "👍", count: 1, me: false },
				],
				"❤️",
				true,
			),
		).toEqual([
			{ emoji: "❤️", count: 1, me: false },
			{ emoji: "👍", count: 1, me: false },
		]);
	});
});

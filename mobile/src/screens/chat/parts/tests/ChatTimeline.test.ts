import { describe, expect, it } from "vitest";
import { buildDatedTimeline } from "../ChatTimeline.tsx";

const labelFor = (iso: string) => iso.slice(0, 10);

describe("buildDatedTimeline", () => {
	it("inserts one separator per day and reverses for the inverted list", () => {
		const messages = [
			{ id: "m1", createdAt: "2026-01-01T12:00:00.000Z" },
			{ id: "m2", createdAt: "2026-01-01T13:00:00.000Z" },
			{ id: "m3", createdAt: "2026-01-02T12:00:00.000Z" },
			{ id: "m4", createdAt: "2026-01-02T13:00:00.000Z" },
		];
		const timeline = buildDatedTimeline(messages, "en", labelFor);
		expect(
			timeline.map((entry) =>
				entry.kind === "separator"
					? "sep:" + entry.label
					: "msg:" + entry.message.id,
			),
		).toEqual([
			"msg:m4",
			"msg:m3",
			"sep:2026-01-02",
			"msg:m2",
			"msg:m1",
			"sep:2026-01-01",
		]);
	});

	it("keeps a single separator for same-day messages", () => {
		const timeline = buildDatedTimeline(
			[
				{ id: "a", createdAt: "2026-03-01T01:00:00.000Z" },
				{ id: "b", createdAt: "2026-03-01T02:00:00.000Z" },
			],
			"en",
			labelFor,
		);
		expect(timeline.filter((entry) => entry.kind === "separator")).toHaveLength(
			1,
		);
	});
});

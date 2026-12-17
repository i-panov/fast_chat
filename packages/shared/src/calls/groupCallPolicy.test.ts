import { describe, expect, it } from "vitest";
import {
	isWeakCallDevice,
	nextVideoCap,
	selectVisibleVideoParticipants,
} from "./groupCallPolicy.ts";

describe("groupCallPolicy", () => {
	it("starts weak devices one ladder step lower", () => {
		expect(isWeakCallDevice(4, 8)).toBe(true);
		expect(isWeakCallDevice(8, 4)).toBe(true);
		expect(isWeakCallDevice(8, 8)).toBe(false);
	});

	it("maps connection quality to the video cap", () => {
		expect(nextVideoCap("poor", 9)).toEqual({
			videoCap: 4,
			lowQuality: true,
		});
		expect(nextVideoCap("lost", 9)).toEqual({
			videoCap: 1,
			lowQuality: true,
		});
		expect(nextVideoCap("good", 9)).toEqual({
			videoCap: 9,
			lowQuality: false,
		});
	});

	it("keeps active speakers first and caps remote video", () => {
		const ids = selectVisibleVideoParticipants({
			participants: [
				{ identity: "me", isLocal: true },
				{ identity: "bob", isLocal: false },
				{ identity: "carol", isLocal: false },
			],
			activeSpeakerIds: ["carol"],
			cap: 1,
		});
		expect(ids).toEqual(["carol"]);
	});
});

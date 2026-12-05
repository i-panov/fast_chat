import { describe, expect, it } from "vitest";
import { callErrorKey } from "./callUi.ts";
import { errorCode } from "./groupCallSession.ts";

describe("errorCode", () => {
	it("maps the federated-only failures", () => {
		expect(errorCode({ code: "group-call-not-federated" })).toBe(
			"notFederated",
		);
		expect(errorCode({ code: "group-call-has-bot" })).toBe("botMember");
	});

	it("keeps the existing join failures", () => {
		expect(errorCode({ code: "group-call-unavailable" })).toBe("livekitDown");
		expect(errorCode({ code: "group-call-full" })).toBe("full");
		expect(errorCode({ code: "group-call-ended" })).toBe("ended");
		expect(errorCode({ code: "group-call-not-group" })).toBe("notGroup");
		expect(errorCode({ code: "busy-caller" })).toBe("selfBusy");
		expect(errorCode({ code: "busy-callee" })).toBe("busy");
	});

	it("maps every named suffix to a specific error message", () => {
		const errors = [
			{ code: "group-call-full" },
			{ code: "group-call-not-federated" },
			{ code: "group-call-has-bot" },
			{ code: "group-call-unavailable" },
			{ code: "group-call-ended" },
			{ code: "group-call-not-group" },
			{ code: "busy-caller" },
			{ code: "busy-callee" },
			new Error("e2eeUnsupported"),
			new Error("noKeys"),
		];

		for (const error of errors) {
			const suffix = errorCode(error);
			expect(suffix).not.toBe("failed");
			expect(callErrorKey(suffix)).not.toBe("call.error.failed");
		}
	});
});

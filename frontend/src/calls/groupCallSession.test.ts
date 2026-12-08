import { describe, expect, it } from "vitest";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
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

	it("maps CSP SecurityError to csp", () => {
		const err = new DOMException(
			"Blocked by Content Security Policy",
			"SecurityError",
		);
		expect(errorCode(err)).toBe("csp");
	});

	it("does not map a non-CSP SecurityError to csp", () => {
		const err = new DOMException("The operation is insecure.", "SecurityError");
		expect(errorCode(err)).toBe("failed");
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
			new DOMException("Blocked by Content Security Policy", "SecurityError"),
		];

		for (const error of errors) {
			const suffix = errorCode(error);
			expect(suffix).not.toBe("failed");
			const key = callErrorKey(suffix);
			expect(key).not.toBe("call.error.failed");
			expect(key in en, `${key} missing in en.json`).toBe(true);
			expect(key in ru, `${key} missing in ru.json`).toBe(true);
		}
	});
});
